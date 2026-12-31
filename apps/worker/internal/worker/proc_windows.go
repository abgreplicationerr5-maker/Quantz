//go:build windows

package worker

import (
	"errors"
	"os/exec"
)

func isWindows() bool { return true }

func configureCommand(cmd *exec.Cmd) {}

// killProcessGroup kills the process and its children via taskkill when available.
func killProcessGroup(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	_ = exec.Command("taskkill", "/T", "/F", "/PID", itoa(cmd.Process.Pid)).Run()
	return cmd.Process.Kill()
}

var errUnsupportedOnPlatform = errors.New("not supported on this platform")
