//go:build fos_hosted

// Package desktophost is empty in the hosted build (-tags fos_hosted,
// W13-34): a hosted install serves no BusinessOS desktop and has no local
// operator mode, so none of its listener or routes compile in.
package desktophost
