package services

// FounderOS W15-06: the notification dispatcher's log lines never carry a
// notification's title or body, which hold people's names and what they
// typed ("Welcome to BusinessOS, <name>!"). TestOneBoxLoopback's log_scan
// found the title in the API log; this keeps it out.

import (
	"go/ast"
	"go/parser"
	"go/token"
	"strings"
	"testing"
)

func TestDispatcherLogsNoNotificationText(t *testing.T) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "notification_dispatcher.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	ast.Inspect(f, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		if pkg, ok := sel.X.(*ast.Ident); !ok || (pkg.Name != "slog" && pkg.Name != "log") {
			return true
		}
		for _, arg := range call.Args {
			ast.Inspect(arg, func(m ast.Node) bool {
				if s, ok := m.(*ast.SelectorExpr); ok {
					if name := s.Sel.Name; name == "Title" || name == "Body" || name == "Message" {
						t.Errorf("%s: %s.%s logs a notification's %s", fset.Position(s.Pos()), exprName(s.X), name, strings.ToLower(name))
					}
				}
				return true
			})
		}
		return true
	})
}

func exprName(e ast.Expr) string {
	if id, ok := e.(*ast.Ident); ok {
		return id.Name
	}
	return "?"
}
