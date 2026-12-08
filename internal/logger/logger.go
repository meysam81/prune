// Package logger is the logging chokepoint: build one *Logger in main and
// inject it everywhere. Never use the zerolog global (depguard enforces it).
package logger

import (
	"os"

	"github.com/meysam81/x/logging"
)

// Logger is the logger every package receives by injection.
type Logger = logging.Logger

// New builds the process logger. It never touches the zerolog/log global
// logger; x/logging does set the package-level zerolog.TimeFieldFormat and
// zerolog.ErrorStackMarshaler.
func New(level string, noColor bool) *Logger {
	l := logging.NewLogger(
		logging.WithLogLevel(level),
		logging.WithColorsEnabled(!noColor),
	)
	return &l
}

// NopPtr returns a zero-value logger for tests; it discards everything.
func NopPtr() *Logger {
	return new(Logger)
}

// UseColor reports whether logs to f may use colour: noColor (the NO_COLOR
// value, no-color.org) is empty and f is a character device. A pipe, a file
// or a container's log driver gets plain text.
func UseColor(f *os.File, noColor string) bool {
	if noColor != "" || f == nil {
		return false
	}
	fi, err := f.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
}
