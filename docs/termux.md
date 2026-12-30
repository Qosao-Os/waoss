# Android with Termux

Install [Termux](https://github.com/termux/termux-app) from F-Droid or its GitHub
releases. Then, inside it:

```sh
pkg install -y git
git clone https://github.com/Qosao-Os/waoss.git
cd waoss
sh scripts/termux-setup.sh
```

This installs Node.js and pnpm, builds WAOSS and adds a `waoss` command.

Keep WAOSS and your projects under the Termux home folder. Shared storage (`/sdcard`)
cannot run programs or hold the links that pnpm creates.

## Choosing a model

A hosted provider is the practical choice on a phone:

```sh
export GROQ_API_KEY=...
waoss use groq your-model-id
```

A model running on the phone itself (through Ollama or llama.cpp) works if the phone has
the memory for one that can call tools. Running it on a computer in your network and
pointing WAOSS at it also works:

```sh
export WAOSS_ALLOW_INSECURE_HTTP=1    # only on a network you trust
waoss use custom your-model-id --base-url http://192.168.1.20:11434/v1
```

## Lite mode

On by default in Termux. It keeps less history in each request, allows fewer steps per
task and reads fewer files for the project overview. `--no-lite` turns it off.

## Dashboard

`waoss dashboard` prints an address you can open in the phone's browser. Android may stop
Termux in the background; `termux-wake-lock` helps.

The setup script has not been tried on a physical device. If a step fails, please open an
issue with what it printed.
