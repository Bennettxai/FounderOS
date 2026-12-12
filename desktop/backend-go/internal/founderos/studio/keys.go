package studio

import (
	"fmt"
	"path"
	"strings"

	"github.com/google/uuid"
)

// Storage keys (W09 §6.4, superseding M02 §6.14): every key Studio and the
// GladOS importer write is the 4-segment <ws>/<module>/<id>/<name> form that
// storage.ParseKey accepts, with <prefix>-<uuid> as the id segment, as
// objKey writes uploads. TestStudioKeysParse checks each builder.

// StyleMediaKey is a style's card media: poster.jpg, loop.mp4 or picker.mp4.
func StyleMediaKey(ws, style uuid.UUID, name string) string {
	return objKey(ws, "style-"+style.String(), name)
}

// StyleVersionMediaKey is one version's card media: v<N>-poster.jpg and so on.
func StyleVersionMediaKey(ws, style uuid.UUID, n int, name string) string {
	return objKey(ws, "style-"+style.String(), fmt.Sprintf("v%d-%s", n, name))
}

// VersionKey is a demo or edit version's video (v<N>.mp4) or poster (v<N>.jpg).
func VersionKey(ws, edit uuid.UUID, n int, ext string) string {
	return objKey(ws, "version-"+edit.String(), fmt.Sprintf("v%d.%s", n, strings.TrimPrefix(ext, ".")))
}

// SourceKey is a training source's file, named by its content hash.
func SourceKey(ws, source uuid.UUID, sha, ext string) string {
	return objKey(ws, "source-"+source.String(), sha+"."+strings.TrimPrefix(ext, "."))
}

// AssetKey is an asset's file under its own name.
func AssetKey(ws, asset uuid.UUID, file string) string {
	return objKey(ws, "asset-"+asset.String(), path.Base(file))
}

// AssetPreviewKey is an asset's preview (preview.png, preview.mp4).
func AssetPreviewKey(ws, asset uuid.UUID, ext string) string {
	return objKey(ws, "asset-"+asset.String(), "preview."+strings.TrimPrefix(ext, "."))
}

// DriveKey is a file linked to Drive, not copied (the Finals): it plays
// through M10's Drive resolver.
func DriveKey(ws uuid.UUID, fileID, name string) string {
	return ws.String() + "/drive/" + fileID + "/" + safeName(path.Base(name))
}
