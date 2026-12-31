//go:build windows

package worker

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"sync"
)

type ptyProcess interface {
	Read(p []byte) (int, error)
	Write(p []byte) (int, error)
	Resize(cols, rows int) error
	Close() error
	Wait() (int, error)
}

// pipePTY is a Windows fallback that connects the shell through pipes.
// Resizing is a no-op because ConPTY is not used.
type pipePTY struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout io.ReadCloser
	once   sync.Once
}

func (p *pipePTY) Read(b []byte) (int, error)  { return p.stdout.Read(b) }
func (p *pipePTY) Write(b []byte) (int, error) { return p.stdin.Write(b) }
func (p *pipePTY) Resize(cols, rows int) error { return nil }
func (p *pipePTY) Close() error {
	p.once.Do(func() {
		if p.cmd.Process != nil {
			_ = killProcessGroup(p.cmd)
		}
		_ = p.stdin.Close()
		_ = p.stdout.Close()
	})
	return nil
}
func (p *pipePTY) Wait() (int, error) {
	err := p.cmd.Wait()
	if err == nil {
		return 0, nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode(), nil
	}
	return -1, nil
}

func defaultShell() string {
	if comspec := os.Getenv("COMSPEC"); comspec != "" {
		return comspec
	}
	return "cmd.exe"
}

func startPTY(shell, cwd string, env []string, cols, rows int) (ptyProcess, string, error) {
	cmd := exec.Command(shell)
	cmd.Dir = cwd
	cmd.Env = env
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, shell, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, shell, err
	}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		return nil, shell, err
	}
	return &pipePTY{cmd: cmd, stdin: stdin, stdout: stdout}, shell, nil
}
