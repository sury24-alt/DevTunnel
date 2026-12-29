// Command devtunnel is the local agent.
package main

import (
	"os"

	"github.com/sury24-alt/devtunnel/agent/cmd"
)

func main() { os.Exit(cmd.Execute()) }
