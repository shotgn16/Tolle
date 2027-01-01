# Choosing an AI

Tolle needs an AI model to write studies, insights and plans. The desktop setup assistant can set one up for you; you can change it any time in **Settings → AI**. Every AI button also has a model picker so you can switch provider, model or thinking for a single request.

| Provider | Runs where | Setup | Thinking | Reads images |
|---|---|---|---|---|
| **Ollama** | your server / PC | Ollama URL, e.g. `http://192.168.1.50:11434` | qwen3, deepseek-r1, gpt-oss, magistral… | gemma3, llava, qwen2.5-vl, llama3.2-vision |
| **OpenAI (ChatGPT)** | cloud | API key | o-series, GPT-5 family (reasoning effort high/low) | GPT-4o, GPT-4.1, GPT-5 |
| **Google Gemini** | cloud | API key from aistudio.google.com | Gemini 2.5 / 3 (thinking budget) | yes |
| **Anthropic Claude** | cloud | API key | extended thinking | yes |
| **OpenAI-compatible** | anywhere | base URL (+ key) | if the server returns reasoning | depends |
| **On-device** | the phone or browser you're using | choose a model; downloads once, then works offline | Gemma 4, Qwen3.5 and others marked *Thinking* | no |

## Thinking mode

When on, models that support it reason step by step before answering. Answers are usually more careful – especially for **In-depth** studies – but slower. The reasoning is saved with the note under **Model reasoning**. If a model doesn't support thinking, Tolle silently retries without it.

## Recommended local models (Ollama)

| Hardware | Model | Notes |
|---|---|---|
| 8 GB RAM / Raspberry Pi 5 | `qwen3:4b`, `gemma3:4b`, `llama3.2:3b` | slow on a Pi but works; use the **Small model** settings |
| 16 GB RAM or 8 GB GPU | `qwen3:8b`, `gemma3:12b` | good everyday quality |
| 24 GB+ GPU | `qwen3:32b`, `gpt-oss:20b`, `gemma3:27b` | best local results |

Pull one vision model (e.g. `gemma3:4b`) if you upload photos of handwritten notes.

## Long answers

Every model has a limit on how long one answer can be. When an answer reaches it, Tolle notices and asks the model to carry on from exactly where it stopped, then joins the parts so the note reads as one piece. It does this up to **Keep going** times (Settings → AI → Answers and model size, normally 3).

If an answer still reaches the limit, it ends with a short note. Then:

- raise **Longest answer** (Settings → AI). 8,000 tokens is roughly 6,000 words.
- choose a lower depth, or ask for less at once
- with Gemini, turn **Thinking** off for long studies, because its thinking counts towards the same limit

## Small models and modest computers

Small instruct models (about 1–8 billion parameters, for example `llama3.2:3b`, `qwen3:4b`, `gemma3:4b`, `phi4-mini`) can write good studies if they're asked the right way. Go to **Settings → AI → Answers and model size** and tap **Small model (1–8B, low-end computer)**. This fills in:

| Setting | Small model | Larger model |
|---|---|---|
| Prompt style | Compact | Detailed |
| Longest answer | 3,000 tokens | 8,000 tokens |
| Keep going | 2 times | 3 times |
| Source text budget | 6,000 characters | 24,000 characters |
| Context window (Ollama) | 8,192 | 16,384 |
| Creativity | 0.4 | 0.6 |
| Repetition penalty (Ollama) | 1.15 | 1.12 |
| Thinking | off | your choice |

**Compact** prompts give the model a few short rules instead of many long ones, put the study sites *before* the task (small models follow what they read last), and ask for every section briefly rather than a few at length. Every value can still be changed. The compact rules themselves can be edited in **Settings → AI instructions → Ground rules – compact**.

Prompt style **Automatic** (the default) uses compact prompts for on-device models and detailed prompts for everything else. The installers choose the small-model settings automatically on computers with less than 20 GB of memory.

## On-device

The AI runs on the device in your hand. After the model has downloaded, it works with **no internet at all**, and nothing you write is sent anywhere. Open **Settings → AI → On-device → AI models**.

### In the phone and tablet apps

There are two kinds of model, and Tolle runs both with engines built into the app:

| | Google AI Edge | GGUF |
|---|---|---|
| The same models as | Google AI Edge Gallery | PocketPal, LM Studio, Ollama |
| File type | `.litertlm` | `.gguf` |
| Runs on (Android) | graphics chip, or processor | processor |
| Runs on (iPhone, iPad) | graphics chip, or processor | graphics chip, or processor |
| Choice | a few dozen | thousands |

**To get one:** tap **Download** on a suggestion. The one marked **Best for this phone** suits your phone's memory. Downloads carry on in the background, resume if the connection drops, and are checked before use. On an iPhone, don't swipe Tolle away until the download finishes. Your first model is put to use straight away; after that, tap **Use** to switch, or pick a model for a single request on its form. **Try it** asks a short question and shows how fast the model is on your phone.

**To find others:** search Hugging Face from the same screen, choose Google AI Edge or GGUF, and tap **Choose file**. For GGUF you'll see several sizes of the same model: **Best choice** marks the usual pick. Anyone can publish on Hugging Face, so prefer names you recognise.

**To use a file you already have:** tap **Import a file** and pick a `.gguf` or `.litertlm` file. Older `.task` files from Google don't work.

**Which size?**

| Phone memory | Good choices |
|---|---|
| 4 GB | Qwen3 0.6B, Gemma 3 1B, Qwen3.5 0.8B |
| 6 GB | Qwen3.5 2B, LFM3 1.7B, SmolLM3 3B |
| 8 GB | Gemma 4 E2B, Qwen3.5 4B |
| 12 GB or more | Gemma 4 E4B |

**Very small models get facts wrong.** The smallest ones (under about 1 GB) write fluently but often mix up people and events in the Bible: in our tests, one said Solomon built the ark. They're fine for rewording your notes or trying Tolle out. For studies, use the largest model your phone runs comfortably, and check references in the Bible reader.

Some of Google's models (marked *needs a free Hugging Face account*) ask you to accept a licence first. Tolle explains how when you tap Download.

**How models run** (at the bottom of the screen):

- When you leave Tolle, it lets go of the model after a few seconds unless it's still writing, so the phone doesn't close Tolle to make room. It's loaded again for your next question, which takes a few seconds.
- **Conversation memory** – how much the model can hold at once. Automatic uses 8,192 tokens on phones with 8 GB of memory or more, and 4,096 on others. More lets it read more of the study sites, but it takes longer and needs more memory.
- **Run on** – graphics chip or processor. If a model closes Tolle or writes nonsense, choose **Processor only**.
- **Processor cores** – leave on automatic unless you like experimenting.

On Android it keeps writing when you switch to another app or turn the screen off. On an iPhone or iPad, keep Tolle on the screen while it writes: iOS pauses it about half a minute after you leave. The screen stays on by itself.

### Models inside PocketPal or AI Edge Gallery

Phones don't let one app read another's files, so models you downloaded there have to be downloaded in Tolle too. There is one other way, on Android: PocketPal can share its loaded model with other apps.

1. In PocketPal, load a model. In its settings turn on **Local API server** and turn off **Auto Offload/Load**. (In the store version this is part of PocketPal Plus; the version on its GitHub page includes it.)
2. In Tolle, go to **Settings → AI**, choose **OpenAI-compatible**, open **Use a model that is already in PocketPal** and tap **Fill in PocketPal's address**.
3. Tap **Save AI settings** and choose the model.

This works offline too. It doesn't work on iPhones, which pause PocketPal as soon as you leave it.

### In a web browser

Browsers use [WebLLM](https://webllm.mlc.ai) with WebGPU (Chrome or Edge 113+, Safari 18+). **AI models** lists everything the browser can run. The model downloads once and is kept by the browser.

### What works with no internet

| Works offline | Needs a connection the first time |
|---|---|
| Bible chat, calling, notes, the reading tracker | Bible text: chapters you've opened before stay available for 30 days or more |
| Any AI feature, with an on-device model | Study sites: pages read before are reused |

Offline, a study of a passage you've never opened is written from what the model itself knows, without the Bible text or commentaries in front of it. Small models can misquote, so check verses when you're back online.

## If a study repeats itself

Smaller local models sometimes get stuck repeating a phrase. Tolle watches for this while the answer is being written: it stops the loop, tries once more with a stronger repetition penalty, and removes any repeats before saving, adding a short note at that point.

If it keeps happening:

- make sure **Settings → AI → Context window** is at least 16384 (Ollama otherwise uses a short window and silently drops part of the request)
- choose a lower depth, or lower the **Source text budget**
- use a bigger model, e.g. `qwen3:14b` instead of `qwen3:4b`

## Source text budget

Each study sends the Bible text and material from the study sites to the model ([what it reads](study-sites.md)). **Settings → AI → Source text budget** limits how many characters (40,000 by default). The more room, the more commentators, historical writings and pastoral material the AI can weigh. With Ollama, Tolle also keeps within the context window. Small models work better with about 6,000. Cloud models are fine with 40,000–80,000.

## Privacy

Cloud providers receive the prompt (your question, notes being analysed and source excerpts). Use Ollama or On-device to keep everything private. API keys are stored encrypted and never shown again after saving.
