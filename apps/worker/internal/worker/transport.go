package worker

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
	"github.com/gorilla/websocket"
)

const (
	wsReadLimit   = 32 << 20
	wsIdleTimeout = 120 * time.Second
	wsPingPeriod  = 25 * time.Second
)

// Peer is one connected transport (direct WebSocket client or relay socket).
type Peer struct {
	w         *Worker
	conn      *websocket.Conn
	send      chan []byte
	done      chan struct{}
	closeOnce sync.Once
}

func newPeer(w *Worker, conn *websocket.Conn) *Peer {
	return &Peer{
		w:    w,
		conn: conn,
		send: make(chan []byte, 1024),
		done: make(chan struct{}),
	}
}

func (p *Peer) close() {
	p.closeOnce.Do(func() {
		close(p.done)
		if p.conn != nil {
			_ = p.conn.Close()
		}
	})
}

// TrySend enqueues data without blocking. Used for high-frequency events.
func (p *Peer) TrySend(data []byte) {
	select {
	case <-p.done:
	case p.send <- data:
	default:
	}
}

// Send enqueues data, waiting for buffer space unless the peer is closed.
func (p *Peer) Send(data []byte) {
	select {
	case <-p.done:
	case p.send <- data:
	}
}

func (p *Peer) SendEnvelope(env protocol.Envelope) {
	data, err := env.Encode()
	if err != nil {
		return
	}
	p.Send(data)
}

func (p *Peer) writeLoop() {
	ticker := time.NewTicker(wsPingPeriod)
	defer ticker.Stop()
	for {
		select {
		case <-p.done:
			return
		case data := <-p.send:
			_ = p.conn.SetWriteDeadline(time.Now().Add(20 * time.Second))
			if err := p.conn.WriteMessage(websocket.TextMessage, data); err != nil {
				p.close()
				return
			}
		case <-ticker.C:
			_ = p.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := p.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				p.close()
				return
			}
		}
	}
}

func (p *Peer) readLoop() {
	p.conn.SetReadLimit(wsReadLimit)
	_ = p.conn.SetReadDeadline(time.Now().Add(wsIdleTimeout))
	p.conn.SetPongHandler(func(string) error {
		return p.conn.SetReadDeadline(time.Now().Add(wsIdleTimeout))
	})
	for {
		msgType, data, err := p.conn.ReadMessage()
		if err != nil {
			return
		}
		_ = p.conn.SetReadDeadline(time.Now().Add(wsIdleTimeout))
		if msgType != websocket.TextMessage {
			continue
		}
		env, derr := protocol.Decode(data)
		if derr != nil {
			continue
		}
		if env.Type == "req" {
			go p.handleRequest(env)
		}
	}
}

func (p *Peer) handleRequest(env protocol.Envelope) {
	result, rpcErr := p.w.Handle(env.Method, env.Params)
	if rpcErr != nil {
		p.SendEnvelope(protocol.NewError(env.ID, rpcErr.Code, rpcErr.Message))
		return
	}
	p.SendEnvelope(protocol.NewResult(env.ID, result))
}

func (w *Worker) hello() protocol.Envelope {
	return protocol.NewHello(w.cfg.WorkerID, w.cfg.Name, w.cfg.Version, w.SystemInfo())
}

func (w *Worker) serveConn(conn *websocket.Conn) {
	p := newPeer(w, conn)
	w.registerPeer(p)
	go p.writeLoop()
	p.SendEnvelope(w.hello())
	p.readLoop()
	w.unregisterPeer(p)
	p.close()
}

func constantTimeEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// Handler returns the HTTP handler that upgrades authorized requests to WebSocket peers.
func (w *Worker) Handler(token string) http.Handler {
	upgrader := websocket.Upgrader{
		ReadBufferSize:  64 * 1024,
		WriteBufferSize: 64 * 1024,
		CheckOrigin:     func(*http.Request) bool { return true },
	}
	handler := http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		got := ""
		if h := r.Header.Get("Authorization"); strings.HasPrefix(strings.ToLower(h), "bearer ") {
			got = strings.TrimSpace(h[len("bearer "):])
		}
		if got == "" {
			got = r.URL.Query().Get("token")
		}
		if !constantTimeEqual(got, token) {
			http.Error(rw, "unauthorized", http.StatusUnauthorized)
			return
		}
		conn, err := upgrader.Upgrade(rw, r, nil)
		if err != nil {
			return
		}
		w.serveConn(conn)
	})
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "application/json")
		_, _ = rw.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("/", handler)
	return mux
}

// Serve runs a direct WebSocket server protected by a bearer token.
// It returns the token in use (a random token is generated when token is empty).
func (w *Worker) Serve(ctx context.Context, addr, token string) (string, error) {
	if token == "" {
		token = randomHex(24)
	}
	srv := &http.Server{
		Addr:              addr,
		Handler:           w.Handler(token),
		ReadHeaderTimeout: 10 * time.Second,
	}
	errCh := make(chan error, 1)
	go func() {
		err := srv.ListenAndServe()
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
		errCh <- err
	}()
	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
		<-errCh
		return token, nil
	case err := <-errCh:
		return token, err
	}
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

func minDuration(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}

func relayURLWithParams(relayURL, role, deviceID, token string) (string, error) {
	u, err := url.Parse(relayURL)
	if err != nil {
		return "", err
	}
	if u.Scheme != "ws" && u.Scheme != "wss" {
		return "", fmt.Errorf("relay url must use ws:// or wss://")
	}
	q := u.Query()
	q.Set("role", role)
	q.Set("deviceId", deviceID)
	q.Set("token", token)
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// RunRelay connects outbound to the Quantz relay and reconnects with backoff until ctx is done.
func (w *Worker) RunRelay(ctx context.Context, relayURL, token, deviceID string) error {
	target, err := relayURLWithParams(relayURL, "worker", deviceID, token)
	if err != nil {
		return err
	}
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return nil
		}
		dialer := websocket.Dialer{HandshakeTimeout: 15 * time.Second}
		conn, resp, derr := dialer.DialContext(ctx, target, nil)
		if derr != nil {
			if ctx.Err() != nil {
				return nil
			}
			status := ""
			if resp != nil {
				status = fmt.Sprintf(" (HTTP %d)", resp.StatusCode)
			}
			log.Printf("relay connection failed%s: %v; retrying in %s", status, derr, backoff)
			if !sleepCtx(ctx, backoff) {
				return nil
			}
			backoff = minDuration(backoff*2, 30*time.Second)
			continue
		}
		backoff = time.Second
		log.Printf("connected to relay as %s", deviceID)
		p := newPeer(w, conn)
		w.registerPeer(p)
		go p.writeLoop()
		p.SendEnvelope(w.hello())
		p.readLoop()
		w.unregisterPeer(p)
		p.close()
		if ctx.Err() != nil {
			return nil
		}
		log.Printf("relay disconnected; reconnecting in %s", backoff)
		if !sleepCtx(ctx, backoff) {
			return nil
		}
		backoff = minDuration(backoff*2, 30*time.Second)
	}
}
