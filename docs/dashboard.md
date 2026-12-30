# Dashboard

```sh
waoss -C path/to/project dashboard
```

It prints an address such as `http://127.0.0.1:4317/#token=...`. Open it in a browser on
the same device. `--port` picks another port. Ctrl+C stops it.

- **Chat** runs one agent, the team, or a review of your changes. Approval questions
  appear in the conversation with the diff.
- **Changes** lists what WAOSS changed, with a diff and an undo button for each task.
- **Files** shows the project. Secret files are not listed.
- **Memory** holds your notes and recent tasks.

The model and provider can be switched at the top. That lasts until you stop the
dashboard; `waoss use` saves a choice.

The same rules apply as in the terminal, including the flags you start it with. One task
runs at a time. Closing the page stops the task and refuses anything still waiting.

## Reaching it from another computer

It only listens on the machine it runs on, on purpose. From elsewhere, use an SSH tunnel:

```sh
ssh -L 4317:127.0.0.1:4317 you@your-server
```

Then open the printed address on your own computer. Keep the local port the same, since
the dashboard checks the host name it is called by.
