// Command fos-catalog-gen writes web/src/api/catalog.gen.ts from the M10
// connections catalogue (spec/modules/M10-connections.md, M10-B01). npm run
// api:gen runs it through scripts/fos/catalog-gen.mjs. With -check it fails
// when the file on disk differs.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
)

func main() {
	out := flag.String("out", "", "output file (default <repo>/"+connections.GenPath+")")
	check := flag.Bool("check", false, "fail when the file differs instead of writing it")
	flag.Parse()
	path := *out
	if path == "" {
		path = filepath.Join(repoRoot(), connections.GenPath)
	}
	body := []byte(connections.GenTS())
	if *check {
		cur, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(cur, body) {
			fmt.Fprintf(os.Stderr, "fos-catalog-gen: %s is out of date; run npm run api:gen\n", path)
			os.Exit(1)
		}
		return
	}
	if err := os.WriteFile(path, body, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "fos-catalog-gen:", err)
		os.Exit(1)
	}
}

func repoRoot() string {
	wd, _ := os.Getwd()
	for dir := wd; ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			return dir
		}
		if filepath.Dir(dir) == dir {
			return wd
		}
	}
}
