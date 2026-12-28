package observability

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"sort"
	"strings"
	"sync"
)

// Log format values accepted by LOG_FORMAT.
const (
	LogFormatText = "text"
	LogFormatJSON = "json"
)

// Logger emits structured log records. Text output preserves the historical
// local log style ([LEVEL] msg key=value ...), while JSON output is one JSON
// object per line for production aggregation. Every field is passed through
// the centralized redaction policy before it is emitted.
type Logger struct {
	mu     sync.Mutex
	format string
	out    io.Writer // nil = standard log writer at call time
}

// NewLogger constructs a logger. format other than "json" falls back to text.
func NewLogger(format string) *Logger {
	if strings.EqualFold(strings.TrimSpace(format), LogFormatJSON) {
		format = LogFormatJSON
	} else {
		format = LogFormatText
	}
	return &Logger{format: format}
}

// SetOutput overrides the JSON output writer (tests). nil restores the standard
// log writer.
func (l *Logger) SetOutput(w io.Writer) {
	if l == nil {
		return
	}
	l.mu.Lock()
	l.out = w
	l.mu.Unlock()
}

// Format returns the configured format.
func (l *Logger) Format() string {
	if l == nil || l.format == "" {
		return LogFormatText
	}
	return l.format
}

// Info logs an informational event.
func (l *Logger) Info(msg string, fields map[string]any) { l.Log("INFO", msg, fields) }

// Warn logs a warning event.
func (l *Logger) Warn(msg string, fields map[string]any) { l.Log("WARN", msg, fields) }

// Error logs an error event.
func (l *Logger) Error(msg string, fields map[string]any) { l.Log("ERROR", msg, fields) }

// Log writes one structured record. Nil-safe: a nil logger writes to the
// package default text logger.
func (l *Logger) Log(level, msg string, fields map[string]any) {
	if l == nil {
		DefaultLogger().Log(level, msg, fields)
		return
	}
	safeFields := RedactMap(fields)
	message := RedactString(msg)
	if l.Format() == LogFormatJSON {
		record := make(map[string]any, len(safeFields)+3)
		record["level"] = strings.ToLower(level)
		record["msg"] = message
		for k, v := range safeFields {
			record[k] = v
		}
		raw, err := json.Marshal(record)
		if err != nil {
			raw = []byte(fmt.Sprintf(`{"level":%q,"msg":%q}`, strings.ToLower(level), message))
		}
		l.mu.Lock()
		out := l.out
		if out == nil {
			out = log.Writer()
		}
		if out != nil {
			_, _ = out.Write(append(raw, '\n'))
		}
		l.mu.Unlock()
		return
	}

	var b strings.Builder
	b.WriteString("[")
	b.WriteString(strings.ToUpper(level))
	b.WriteString("] ")
	b.WriteString(message)
	if len(safeFields) > 0 {
		keys := make([]string, 0, len(safeFields))
		for k := range safeFields {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			b.WriteString(" ")
			b.WriteString(k)
			b.WriteString("=")
			b.WriteString(formatLogValue(safeFields[k]))
		}
	}
	log.Print(b.String())
}

func formatLogValue(v any) string {
	switch value := v.(type) {
	case nil:
		return ""
	case string:
		if value == "" || strings.ContainsAny(value, " \t\r\n\"=") {
			return fmt.Sprintf("%q", value)
		}
		return value
	case error:
		return formatLogValue(RedactString(value.Error()))
	default:
		return fmt.Sprintf("%v", value)
	}
}
