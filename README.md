# Quira — Local AI Interface

> A brutalist, private chat interface for [Ollama](https://ollama.com) — runs 100% on your machine.

![Quira UI](./screenshots/quira-preview.png)

## Features

- ⚡️ **Brutalist Design Language** — exposed grids, raw layout, hard borders, zero-blur offsets, and square corners.
- 🌓 **Light & Dark Modes** — switch seamlessly between a warm brutalist light mode and a high-contrast OLED black dark mode.
- 💬 **Streaming Responses** — watch answers render in real time.
- 📄 **File Analysis** — attach PDFs, code files, text documents, or images.
- 🔢 **Full Math Support** — mathematical equations beautifully rendered via LaTeX and KaTeX (`$inline$` and `$$display$$`).
- 🖥️ **Syntax Highlighting** — copy code with one click; supports 30+ programming languages.
- 🗂️ **IndexedDB Local Storage** — stores your conversation history securely inside your browser's persistent storage.
- 🔒 **100% Private** — runs fully local. No data ever leaves your computer.

---

## Quick Start

### Windows
```
Double-click:  Start Quira.bat
```
The virtual environment setup is fully automatic on first run.

### Mac & Linux
```bash
chmod +x start.sh
./start.sh
```
*(On macOS, you can also right-click `start.sh` → Open With → Terminal)*

Then open your browser to **http://127.0.0.1:8765**

---

## Technical Details

- **Frontend**: Single-page vanilla HTML/CSS/JS. No framework footprint.
- **Backend**: Python standard library (`http.server` & `urllib`) — Zero `pip` dependencies.
- **Storage**: IndexedDB (using a lightweight key-value store wrapper in `db.js`). Large file attachment context is stripped before saving to keep your storage footprint as close to 0MB as possible.
- **Licenses**: MIT licensed. Ready to fork, modify, or publish.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Enter` | Send message |
| `Shift + Enter` | Insert newline in message |
| `Ctrl/Cmd + K` | Start new conversation |
| `Escape` | Close settings / mobile sidebar |

---

## Legal & Disclaimer

Quira is an independent open-source project. It is **not affiliated with, endorsed by, or sponsored by** Ollama, OpenAI, Anthropic, or any other commercial entity. The name **Quira** is coined and unregistered, making it safe for you to publish under your own GitHub account.
