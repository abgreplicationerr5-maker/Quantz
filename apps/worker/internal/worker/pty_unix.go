//go:build !windows

package worker

import (
	"errors"
	"os"
	"os/exec"
	"syscall"

	"github.com/creack/pty"
)

type ptyProcess interface {
	Read(p []byte) (int, error)
	Write(p []byte) (int, error)
	Resize(cols, rows int) error
	Close() error
	Wait() (int, error)
}

type unixPTY struct {
	file *os.File
	cmd  *exec.Cmd
}

type winSize struct {
	Rows uint16
	Cols uint16
	X    uint16
	Y    uint16
}

func (u *unixPTY) Read(p []byte) (int, error)  { return u.file.Read(p) }
func (u *unixPTY) Write(p []byte) (int, error) { return u.file.Write(p) }
func (u *unixPTY) Resize(cols, rows int) error {
	return pty.Setsize(u.file, &pty.Winsize{Rows: uint16(rows), Cols: uint16(cols)})
}
func (u *unixPTY) Close() error {
	if u.cmd != nil && u.cmd.Process != nil {
		_ = syscall.Kill(-u.cmd.Process.Pid, syscall.SIGHUP)
		_ = u.cmd.Process.Kill()
	}
	return u.file.Close()
}
func (u *unixPTY) Wait() (int, error) {
	err := u.cmd.Wait()
	if err == nil {
		return 0, nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode(), nil
	}
	// If the terminal was closed by the client, report a neutral exit code.
	_ = syscall.Kill(-u.cmd.Process.Pid, syscall.SIGKILL)
	return -1, nil
}

func defaultShell() string {
	if sh := os.Getenv("SHELL"); sh != "" {
		return sh
	}
	for _, candidate := range []string{"/bin/bash", "/bin/zsh", "/bin/sh"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return "/bin/sh"
}

func startPTY(shell, cwd string, env []string, cols, rows int) (ptyProcess, string, error) {
	cmd := exec.Command(shell)
	cmd.Dir = cwd
	cmd.Env = env
	file, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: uint16(rows), Cols: uint16(cols)})
	if err != nil {
		return nil, shell, err
	}
	return &unixPTY{file: file, cmd: cmd}, shell, nil
}
