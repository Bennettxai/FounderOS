package usage

import (
	"bytes"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The P6 handlers: thin (parse, call the service, write).

func (h *handlers) period(c *gin.Context) (Period, bool) {
	p, err := h.s.ParsePeriod(c.Request.Context(), c.Query("period"), c.Query("at"))
	if err != nil {
		platform.Fail(c, err)
		return p, false
	}
	return p, true
}

// filters reads filter[<dim>]=<key>; an empty key means the key is absent.
func filtersOf(c *gin.Context) (Filters, error) {
	f := Filters{}
	for k, v := range c.QueryMap("filter") {
		if _, ok := dimColumn[k]; !ok {
			return nil, platform.BadRequest("invalid_filter", "Filters are agent, computer, module, person, kind, provider or model.")
		}
		f[k] = strings.TrimSpace(v)
	}
	return f, nil
}

func (h *handlers) summary(c *gin.Context) {
	p, ok := h.period(c)
	if !ok {
		return
	}
	out, err := h.s.Summary(c.Request.Context(), p)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) breakdown(c *gin.Context) {
	p, ok := h.period(c)
	if !ok {
		return
	}
	f, err := filtersOf(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	by := c.Query("by")
	if by == "" {
		by = "agent"
	}
	out, err := h.s.Breakdown(c.Request.Context(), p, by, f)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) series(c *gin.Context) {
	p, ok := h.period(c)
	if !ok {
		return
	}
	out, err := h.s.Series(c.Request.Context(), p, c.Query("by"), c.Query("bucket"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) events(c *gin.Context) {
	p, ok := h.period(c)
	if !ok {
		return
	}
	f, err := filtersOf(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	pg, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.Events(c.Request.Context(), p, f, pg.Limit, pg.Cursor)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) llm(c *gin.Context) {
	p, ok := h.period(c)
	if !ok {
		return
	}
	out, err := h.s.LLM(c.Request.Context(), p, c.Query("by"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) export(c *gin.Context) {
	if f := c.Query("format"); f != "" && f != "csv" {
		platform.Fail(c, platform.BadRequest("invalid_format", "format is csv."))
		return
	}
	p, ok := h.period(c)
	if !ok {
		return
	}
	var buf bytes.Buffer
	if err := h.s.Export(c.Request.Context(), p, &buf); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Header("Content-Disposition", `attachment; filename="founderos-usage-`+p.Kind+`-`+p.At+`.csv"`)
	c.Header("Cache-Control", "no-store")
	c.Data(http.StatusOK, "text/csv; charset=utf-8", buf.Bytes())
}

func (h *handlers) credits(c *gin.Context) {
	out, err := h.s.Credits(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) refresh(c *gin.Context) {
	if err := h.s.RefreshCredits(c.Request.Context()); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusAccepted)
}

func (h *handlers) owner(c *gin.Context) {
	out, err := h.s.Owner(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) billing(c *gin.Context) {
	out, err := h.s.Billing(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) invoices(c *gin.Context) {
	pg, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.Invoices(c.Request.Context(), pg.Limit, pg.Cursor)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type portalBody struct {
	ReturnTo string `json:"return_to"`
}

type urlResult struct {
	URL string `json:"url"`
}

func (h *handlers) portal(c *gin.Context) {
	var in portalBody
	if c.Request.ContentLength != 0 {
		if err := c.ShouldBindJSON(&in); err != nil {
			platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON."))
			return
		}
	}
	u, err := h.s.Portal(c.Request.Context(), in.ReturnTo)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, urlResult{URL: u})
}

func (h *handlers) checkout(c *gin.Context) {
	var in CheckoutInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with plan."))
		return
	}
	u, err := h.s.Checkout(c.Request.Context(), in, strings.TrimSpace(c.GetHeader(platform.IdempotencyHeader)))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, urlResult{URL: u})
}

func (h *handlers) stripeHook(c *gin.Context) {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, 1<<20))
	if err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The event couldn't be read."))
		return
	}
	if err := h.s.StripeHook(c.Request.Context(), body, c.GetHeader("Stripe-Signature")); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
