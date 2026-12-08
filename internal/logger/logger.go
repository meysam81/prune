// Package logger is the logging chokepoint: build one *Logger in main and
// inject it everywhere. Never use the zerolog global (depguard enforces it).
package logger

import (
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
