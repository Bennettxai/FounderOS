package share

import "github.com/gin-gonic/gin"

type contentQuery struct {
	WindowID string `form:"window_id"`
	// ruleid: fos-go-share-accepts-resource-id
	ThreadID string `form:"thread_id"`
}

type promptBody struct {
	Text string `json:"text"`
	// ruleid: fos-go-share-accepts-resource-id
	TableID string `json:"table_id,omitempty"`
}

func (h *handlers) content(c *gin.Context) {
	// ok: fos-go-share-accepts-resource-id
	win := c.Param("window_id")
	// ruleid: fos-go-share-accepts-resource-id
	ref := c.Query("ref_id")
	// ruleid: fos-go-share-accepts-resource-id
	machine := c.Param("computer_id")
	var q contentQuery
	_ = c.ShouldBindQuery(&q)
	h.serve(c, win, ref, machine)
}

func (h *handlers) serve(c *gin.Context, win string, ref string, machine string) {
	// ok: fos-go-share-accepts-resource-id
	h.resolve(c.Request.Context(), win)
}
