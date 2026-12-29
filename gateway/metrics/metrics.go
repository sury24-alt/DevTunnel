// Package metrics counts what the gateway does, for Prometheus. No metric is
// labelled with a tunnel, workspace or address: those would let visitors create
// time series, and would show customers' names to whoever reads the metrics.
package metrics

import (
	"net/http"
	"strconv"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Metrics does nothing when nil.
type Metrics struct {
	reg       *prometheus.Registry
	responses *prometheus.CounterVec
	refused   *prometheus.CounterVec
	faults    prometheus.Counter
	duration  prometheus.Histogram
	inFlight  prometheus.Gauge
	connected prometheus.Counter
	syncs     *prometheus.CounterVec
	lastSync  prometheus.Gauge
}

func New() *Metrics {
	name := func(n, help string) prometheus.Opts {
		return prometheus.Opts{Namespace: "devtunnel", Subsystem: "gateway", Name: n, Help: help}
	}
	m := &Metrics{
		reg: prometheus.NewRegistry(),
		responses: prometheus.NewCounterVec(prometheus.CounterOpts(name("responses_total",
			"Requests that reached a tunnel, by class of the answer. A tunnel that failed counts as 5xx.")), []string{"class"}),
		refused: prometheus.NewCounterVec(prometheus.CounterOpts(name("refused_total",
			"Requests that the gateway answered itself, by status code.")), []string{"code"}),
		faults: prometheus.NewCounter(prometheus.CounterOpts(name("faults_total",
			"Requests that the network lab disturbed. They are in no other metric."))),
		duration: prometheus.NewHistogram(prometheus.HistogramOpts{
			Namespace: "devtunnel", Subsystem: "gateway", Name: "response_seconds",
			Help:    "Time until the response starts, including the developer's application.",
			Buckets: []float64{.0025, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10, 30, 60},
		}),
		inFlight: prometheus.NewGauge(prometheus.GaugeOpts(name("requests_in_flight",
			"Requests being handled now, including open WebSockets."))),
		connected: prometheus.NewCounter(prometheus.CounterOpts(name("tunnel_connections_total",
			"Agent connections accepted, including reconnections."))),
		syncs: prometheus.NewCounterVec(prometheus.CounterOpts(name("control_plane_syncs_total",
			"Synchronisations with the control plane.")), []string{"result"}),
		lastSync: prometheus.NewGauge(prometheus.GaugeOpts(name("control_plane_last_sync_timestamp_seconds",
			"When the control plane last answered. Revocations wait while it does not."))),
	}
	m.reg.MustRegister(m.responses, m.refused, m.faults, m.duration, m.inFlight, m.connected, m.syncs, m.lastSync,
		collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	// Present from the start, so that a first error is an increase.
	for _, c := range []string{"2xx", "3xx", "4xx", "5xx"} {
		m.responses.WithLabelValues(c)
	}
	m.syncs.WithLabelValues("ok")
	m.syncs.WithLabelValues("error")
	return m
}

// Tunnels sets the function that counts the connected tunnels.
func (m *Metrics) Tunnels(count func() int) {
	if m == nil {
		return
	}
	m.reg.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{
		Namespace: "devtunnel", Subsystem: "gateway", Name: "tunnels", Help: "Connected tunnels.",
	}, func() float64 { return float64(count()) }))
}

func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.reg, promhttp.HandlerOpts{})
}

// Begin counts a request as in flight until the returned function is called.
func (m *Metrics) Begin() func() {
	if m == nil {
		return func() {}
	}
	m.inFlight.Inc()
	return m.inFlight.Dec
}

func (m *Metrics) Response(status int, latency time.Duration) {
	if m == nil {
		return
	}
	class := "other" // applications may send any number up to 999
	if status < 600 {
		class = strconv.Itoa(status/100) + "xx"
	}
	m.responses.WithLabelValues(class).Inc()
	if status != http.StatusSwitchingProtocols {
		m.duration.Observe(latency.Seconds())
	}
}

func (m *Metrics) Refused(code int) {
	if m != nil {
		m.refused.WithLabelValues(strconv.Itoa(code)).Inc()
	}
}

func (m *Metrics) Fault() {
	if m != nil {
		m.faults.Inc()
	}
}

func (m *Metrics) TunnelConnected() {
	if m != nil {
		m.connected.Inc()
	}
}

func (m *Metrics) Sync(err error) {
	if m == nil {
		return
	}
	if err != nil {
		m.syncs.WithLabelValues("error").Inc()
		return
	}
	m.syncs.WithLabelValues("ok").Inc()
	m.lastSync.SetToCurrentTime()
}
