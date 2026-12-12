package platform

import (
	"encoding/base64"
	"encoding/json"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
)

// List limits (§6.3).
const (
	DefaultLimit = 50
	MaxLimit     = 200
)

// Page is ?limit=&cursor=.
type Page struct {
	Limit  int
	Cursor string
}

// ParsePage reads limit and cursor. A bad limit is a 400.
func ParsePage(c *gin.Context) (Page, error) {
	p := Page{Limit: DefaultLimit, Cursor: c.Query("cursor")}
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > MaxLimit {
			return p, BadRequest("invalid_limit", "limit must be a whole number from 1 to 200.")
		}
		p.Limit = n
	}
	if len(p.Cursor) > 512 {
		return p, BadRequest("invalid_cursor", "That cursor isn't valid.")
	}
	return p, nil
}

// List is the §6.3 list response.
type List[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// NewList never returns null items.
func NewList[T any](items []T, next *string) List[T] {
	if items == nil {
		items = []T{}
	}
	return List[T]{Items: items, NextCursor: next}
}

// EncodeCursor makes an opaque cursor from v.
func EncodeCursor(v any) string {
	b, _ := json.Marshal(v)
	return base64.RawURLEncoding.EncodeToString(b)
}

// DecodeCursor reads a cursor made by EncodeCursor. A bad cursor is a 400.
func DecodeCursor(s string, v any) error {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || json.Unmarshal(b, v) != nil {
		return BadRequest("invalid_cursor", "That cursor isn't valid.")
	}
	return nil
}

// timeIDCursor orders by (time desc, id desc).
type timeIDCursor struct {
	At time.Time `json:"t"`
	ID string    `json:"i"`
}
