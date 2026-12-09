package board

import (
	"context"
	"errors"
	"math"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// countTimeout bounds the count a scrape runs.
const countTimeout = 2 * time.Second

// RegisterMetrics registers the gauge prune_boards on reg. Each scrape counts
// the boards under a 2 s timeout and reports NaN when that fails, so the
// alert on the board limit does not fire on a read error. A second
// registration on the same registerer replaces the first.
func RegisterMetrics(reg prometheus.Registerer, s interface {
	Count(context.Context) (int, error)
}) error {
	g := prometheus.NewGaugeFunc(prometheus.GaugeOpts{
		Name: "prune_boards",
		Help: "Boards stored.",
	}, func() float64 {
		ctx, cancel := context.WithTimeout(context.Background(), countTimeout)
		defer cancel()
		n, err := s.Count(ctx)
		if err != nil {
			return math.NaN()
		}
		return float64(n)
	})
	err := reg.Register(g)
	var already prometheus.AlreadyRegisteredError
	if errors.As(err, &already) {
		reg.Unregister(already.ExistingCollector)
		err = reg.Register(g)
	}
	return err
}
