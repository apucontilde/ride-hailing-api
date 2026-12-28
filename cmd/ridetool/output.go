package main

import (
	"fmt"
	"io"
)

// writeText writes CLI output; a closed stdout/stderr has no recovery path.
func writeText(w io.Writer, text string) {
	if _, err := io.WriteString(w, text); err != nil {
		return
	}
}

// writeLine writes one formatted line to CLI output.
func writeLine(w io.Writer, line string) {
	if _, err := fmt.Fprintln(w, line); err != nil {
		return
	}
}

// writeFormat writes formatted CLI output.
func writeFormat(w io.Writer, format string, args ...any) {
	if _, err := fmt.Fprintf(w, format, args...); err != nil {
		return
	}
}
