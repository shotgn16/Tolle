# Changelog

## 0.9.7

**Follow-up questions**
- **Ask** now keeps to the subject. Before, the AI was shown the last questions and answers, but Tolle looked up passages
  for the new question alone. Now "What about at night?" after a question about anxiety looks up anxiety again, and
  "What about verse 29?" after Romans 8:28 reads Romans 8:29.
- It remembers up to six questions back: the last answer in full where it fits, and the gist of those before it.
- A question about something new still starts afresh.
- **Follow on from…** on the home and Ask screens carries on with the question you asked last.
- **Ask about this study**: ask questions under a passage study, insight or study plan, and the answer knows what it says.

**Please note**
- On Android this installs over 0.9.6.
- An AI on your phone can only hold a short part of the conversation, so very long answers are shortened for it.

## 0.9.6

**Fixed**
- **Tolle opens quickly again on phones**, also with a large offline library. The first screen no longer waits for the
  whole library and all recent pages to be read. Since 0.9.5 this got slower with every question.
- **Coming back to Tolle:** an AI model on the phone stayed in memory after you left, so Android closed Tolle to make room
  and it had to start again. The model is now released a few seconds after you leave, unless it's still writing, and loaded
  again for your next question.
- Tolle could run out of memory and close while saving many recent pages or a large file.
- Moving quickly between screens can no longer show two at once.

**Please note**
- On Android this installs over 0.9.5. Nothing is downloaded again. In the first minute after the update, Tolle
  rearranges its recent pages in the background.
- The first answer after you've been in another app takes a few seconds longer, while the model loads.

## 0.9.5

**Follows a topic through Scripture**
- Ask about anxiety in your life, and Tolle looks up *anxiety* and *care* in the dictionaries and topical indexes, studies
  the passages they point to, and follows the cross references to related ones.
- **Works with AI that runs on your phone.** Until now, a question without a Bible reference was answered by those models
  from memory: nothing was looked up.
- Works without a connection too, using your offline library and key passages for more than fifty subjects.
- Used by **Ask**, **Insights**, the **Study builder** and **Passage study** with a focus.
- **How Tolle followed…** under an answer shows the words it looked up and the passages they led to.

**More to draw on**
- New sources: **Nave's Topical Bible** and **Passages by topic** from OpenBible.info.
- Quick answers also use cross references, topical indexes, dictionaries and pastoral writing.
- The Bible's own words get more of the room, so small models always see the passages.
- **Settings → Sources** explains that every source switched on is used. The menu on each card only says what kind it is.

**Please note**
- On Android this installs over 0.9.4.
- Answers take a little longer to start, because more pages are read first. Switch off sources you don't want in
  **Settings → Sources**.
- StudyLight still refuses requests from Tolle, so its pages are usually unavailable.

## 0.9.4

**Choose several things at once**
- **Select**, or press and hold a row on a phone, puts a tick box on every row. A bar at the bottom has **Select all** and
  what you can do. Before anything is deleted, Tolle says how many and which.
- **Study notes, passage studies, insights and study plans:** delete, download, or move to **Your files**.
- **Inside a study:** delete several notes and files together.
- **Offline library:** pause, continue, check or remove several downloads; keep or replace several changed pages; delete
  several of your files.
- **Questions, conversations and reflections:** delete several. **Tasks:** take finished ones off the list.

**Delete single pages from a download**
- Open a download to delete some of its pages, or every page that matches the site and chapter you picked.
- They aren't downloaded again. **Bring back** on the same screen undoes that.

**Please note**
- On Android this installs over 0.9.3.

## 0.9.3

**Your files**
- Files you add under **Offline library → Your files** no longer appear as study notes. The ones 0.9.0 to 0.9.2 listed
  there move to **Your files** by themselves. Files with a note or an analysis stay where they are.
- **See how far it is:** a progress box counts the files waiting, being read and done, and shows the result for each. It
  also shows under **Study notes** and **Tasks**, and in the notification when Tolle is in the background.
- One file that can't be added no longer stops the rest, and you can try it again.
- **Show in Study notes** and **Move to Your files** on a file's page move it yourself.

**Please note**
- On Android this installs over 0.9.2. Keep Tolle open or minimised until all files are done: swiping it away drops the
  ones still waiting.

## 0.9.2

**Fixed**
- **Android: downloads and AI tasks carry on at full speed while another app is open.** On phones with a recent Android
  they stopped soon after you left Tolle, although the notification still said "Tolle is working".
- The number of pages in that notification keeps up.

**Please note**
- On Android this installs over 0.9.1. Downloads continue where they stopped.

## 0.9.1

**Fixed**
- **Restore a backup** on phones: Android refused to let you choose your `.tolle` file. Backups made with 0.8.0 and 0.9.0
  are fine and can be restored. Adding Markdown files had the same problem.
- **Offline library → Preferences → Storage limit** keeps the number you type, such as 1024. A number that can't be used
  now says so instead of showing "Saved".
- **Settings → Account → Your name** is kept on phones running on their own.
- Switches keep their shape beside a long label.

**Please note**
- On Android this installs over 0.9.0: nothing to uninstall, and nothing is lost.

## 0.9.0

**Keeps working in the background**
- **Android:** downloads and AI tasks carry on when you switch apps or turn the screen off, with a small notification.
  Swipe Tolle away to stop them.
- **iPhone and iPad:** Tolle uses the half minute iOS allows after you leave, then continues when you come back.
- **A notification when an AI task finishes**, or when a download is ready, if you're not looking at Tolle. Home
  Assistant can send it too (**Settings → Devices & notifications**).

**Much more to study with, all of it available offline**
- Whole commentaries: Jamieson, Fausset & Brown, John Gill, Adam Clarke, John Calvin, Keil & Delitzsch and the
  Tyndale Open Study Notes.
- Cross references for each verse, every Greek and Hebrew word with its meaning and grammar, and the people, places
  and events of each chapter.
- Smith's Bible Dictionary and Torrey's Topical Textbook, next to Easton's.
- For books you already saved, the Offline library offers to add these.

**Your own files**
- Add PDFs, Word documents and text files in **Offline library → Browse & add → Your files**. Studies use the parts that
  mention your passage or word, and say so. Tolle keeps an encrypted copy, never touches your original, and can export
  it again.

**Your library outside Tolle** (phone and tablet app running on its own)
- **Keep a copy I can open without Tolle:** your notes and saved pages as web pages in your phone's own files. Off until
  you turn it on, because these copies aren't encrypted.
- **Save a copy / Load a copy:** the whole library in one encrypted file, to move to another phone.

**Fixed**
- Greek and Hebrew in AI answers appear as letters, not as codes such as `$\delta\omicron$`. Notes you already have are
  shown correctly too.
- Web addresses in answers become named links, and misspelt ones are put right.
- Saving is safer on phones: a file is written completely before it replaces the old one, so closing Tolle at the wrong
  moment can't damage it.
- Small AI models get a mix of sources that fits, instead of a sliver of every one.

**Please note**
- **StudyLight refuses requests from apps like Tolle**, so its pages are usually unavailable. The new sources cover much of
  the same ground.
- **Updating on Android from 0.8.0 or earlier:** those builds had temporary keys, so Android won't update over them. Make a backup
  in **Settings → Account** and save it outside Tolle, then uninstall, install this version and restore. Saved books
  and AI models download again. Phones connected to a Tolle server lose nothing.
- New sources mean bigger downloads and more pages read for each study. Switch off any you don't want in
  **Settings → Sources**.

## 0.8.0

**Offline library**
- Keep Bible text, commentaries, the Church Fathers, original languages and dictionary entries for use without a
  connection: on your phone when the app runs on its own, otherwise on your Tolle server. Encrypted, like
  everything else.
- **Books you study often are saved for you**, starting with the chapters you use most. You can have Tolle suggest
  them instead, or turn it off.
- **Browse & add** shows what each study site has for a book, with page counts and sizes. Choose the sites and
  chapters. There are also ten whole Bibles and dictionary words.
- Saved copies are used first. The Bible reader and every AI note say whether a text was your saved copy, a recent
  copy or online.
- **Nothing saved is replaced without your approval.** Tolle compares your copies with the sites, marks the words
  that differ, and you choose. Check whenever you like, or on a schedule.
- Edit a saved text, compare it with earlier ones and bring them back. **History** lists every change.
- Pause and continue downloads, set a storage limit, and on phones download on Wi-Fi only.
- Downloads go gently: one page at a time from each site, and only pages the site allows.

**Fixed**
- Obadiah, Philemon, 2 John, 3 John and Jude showed only their first verse.
- Young's Literal Translation is no longer offered by bible-api.com, so it made way for the Berean Standard Bible.

**Please note**
- After this update, Tolle starts saving a book you've studied three times in the last 30 days. To stop that first,
  see **Offline library → Preferences**.
- On a server and in Home Assistant, saved pages are part of your data and its backups. The limit is 500 MB per person.
- **Updating on Android:** if your phone won't install this over an earlier version, make a backup in
  **Settings → Account** first, then uninstall the old app, install this one and restore the backup. Phones connected to
  a Tolle server lose nothing.

## 0.7.0

**Choose your own offline AI models, on your phone**
- New **AI models** screen (**Settings → AI → On-device**) in the Android, iPhone and iPad apps. Download a
  model once and it works with no internet.
- **Google AI Edge models** – the same files as Google AI Edge Gallery, such as Gemma 4 E2B and E4B, run with
  Google's own engine on the graphics chip or processor.
- **GGUF models** – the kind PocketPal uses: Qwen, Llama, Gemma, Phi, Mistral, Granite and thousands more,
  run with llama.cpp.
- Suggestions suited to your phone's memory, a search of Hugging Face, and import of model files you already
  have. Downloads continue in the background, resume after a lost connection, and are checked before use.
- **Try it** shows an answer and the model's speed on your phone. You can set the conversation memory, the
  graphics chip or processor, and the number of cores.
- On Android, Tolle can also use the model that is loaded in PocketPal, through PocketPal's local API server.
- In web browsers, on-device AI now offers every model the browser can run, not just five.

**Better offline**
- Fixed: if a study site couldn't be reached once, Tolle remembered it as missing for 30 days. Pages are now
  tried again next time, and an older copy is used while you're offline.
- With no connection, studies start straight away instead of waiting for each site.

**Please note**
- The iPhone and iPad app now needs iOS 16.4 or newer.
- The apps are larger, because they contain the two AI engines.

## 0.6.0

**Your data stays put in Home Assistant**
- Fixed: the Home Assistant app could store its data inside itself instead of Home Assistant's storage, so
  every update or restart reset your settings and signed you out. Everything now lives in Home
  Assistant's storage: kept through updates and included in backups. **Settings → About & security**
  shows where.
- Fixed: signing in automatically from the Home Assistant sidebar didn't work.

**Everyone gets their own account**
- Everyone in Home Assistant gets their own private Tolle account the first time they open it from the
  sidebar, with no password needed. The first person becomes the administrator. If an older account has
  the same name, Tolle asks once whether it's theirs.
- New **Settings → People** for administrators: add people outside Home Assistant (with a temporary
  password they replace on first sign-in), reset passwords, make or remove administrators, switch
  accounts off and on, disconnect from Home Assistant, rename and delete. Shows when each person was last
  active and on how many devices. Automatic Home Assistant accounts can be turned off.
- Accounts made through Home Assistant can set a password in **Settings → Account** for the phone apps.

**Download your notes**
- **Download** on every study, and **Download all** for your whole library: Markdown, or a page to print
  or save as PDF. Includes the AI notes (clearly marked, with model and sources) alongside your own;
  optionally the AI's reasoning.

## 0.5.0

**Ask anything**
- New **Ask** screen, and an **Ask anything** box at the top of the home screen: ask any question about the
  Bible or about life in your own words.
- Tolle finds the passages that answer it (references you typed plus the AI's best passages), reads the
  Bible text and commentaries, and answers with a short direct answer first, then what the Bible says, how
  Christians have understood it, what it means for your life and passages to read.
- **Quick answer** or **Thorough** (every source, more passages). Follow-up questions remember the thread.
  Passages link to the Bible reader. "Talk it through in Bible chat" carries on as a conversation.
- Questions are saved with your study notes and listed on the Ask screen. Works with a server and on a
  phone on its own. The answering instructions can be edited.
- On phones, **Ask** joins the bottom tabs (Home, Ask, Bible, Chat). Study notes are under More.

## 0.4.2

- **Updates always show up.** The app's screens now load from an address that changes with every version,
  so a browser or the Home Assistant app can never keep running an old copy. In 0.4.0 this could hide
  Bible chat until the cache was cleared.
- **Home Assistant signs you in.** Opened from the Home Assistant sidebar, Tolle remembers your Home
  Assistant user after you sign in once, then signs you in automatically: after restarts, updates, a
  cleared cache or on a new phone. This only trusts Home Assistant's own internal connection, never the
  open network port.
- **Stay signed in.** Sign-ins now renew themselves while you use Tolle, instead of running out after 30 days.

## 0.4.0

**Answers are no longer cut off**
- When an answer reaches the model's length limit, Tolle asks it to carry on from exactly where it stopped
  and joins the parts seamlessly (up to 3 times by default). Works with Ollama, ChatGPT, Gemini, Claude,
  OpenAI-compatible servers and on-device models.
- Gemini gets room for both its thinking and the answer, which was the most common cause of cut-off studies.
- New settings: **Longest answer** and **Keep going** (Settings → AI → Answers and model size).

**Bible chat**
- Talk about life, faith or a passage and get warm, honest answers with Bible references – a
  conversation, not a study. Conversation starters, ask again, copy, rename and delete.
- Works with a server and on a phone on its own; replies carry on in the background like other tasks.
- Clear guidance and crisis numbers if someone is struggling. The chat's instructions can be edited.

**Small instruct models and modest computers**
- **Compact** prompt style for small models: short rules, sources before the task, focused sections.
- One-tap **Small model** and **Larger model** settings; every value stays editable.
- **Automatic** prompt style uses compact prompts for on-device models. The installers choose small-model
  settings on computers with less than 20 GB of memory.
- New **Repetition penalty** setting for Ollama.

**Every source, every voice**
- Big study pages are now split into their separate works. StudyLight's ~40 commentaries and Bible Hub's ~15
  are each labelled with author, date and kind (early church, Reformation & Puritan, 1700s–1800s, original
  languages, sermons & pastoral, modern). The space is shared out so every kind is heard, not just the
  first commentator on the page.
- New sources: Bible Hub commentaries (Pulpit Commentary, MacLaren, Spurgeon's *Treasury of David*,
  Keil & Delitzsch…), the Church Fathers verse by verse (Catena Bible), the Greek/Hebrew interlinear with
  Strong's numbers, and Easton's Bible Dictionary for topics. Existing users get them automatically.
- The AI is asked to compare the commentators across the centuries and to use the historical,
  original-language and pastoral material, naming its sources. This guidance can be edited.
- Sites are read six at a time, so studies with more sources don't take longer. The source budget is now
  40,000 characters, kept within Ollama's context window automatically.
- Settings → Sources: choose what each source looks up (passage, verse, chapter, book or topic word),
  test shows how many works were found, and "Add back built-in sources".

**Appearance**
- New **Settings → Appearance**: light, dark or match the device; choose the main colour and the AI colour
  from presets or any colour. A warning appears if the two are too alike. Shows instantly when the app opens.

## 0.3.2

- Phones and tablets: the menu no longer slides up under the status bar (clock and battery), and
  every edge of the screen now keeps clear of the status bar, notch and gesture bar.
- The layout check before each release now includes a phone that draws under its status bar.

## 0.3.1

**Phones and tablets: layout fixes**
- The top bar no longer grows tall on short pages, so the menu button stays at the top (Study notes,
  Bible, Tasks and others).
- No page is wider than the screen any more. Settings used to push past the edge on phones and iPads.
- Long AI model names are shortened in the top bar, and long button labels wrap on small phones.
- Every screen is now checked on Android phones, iPhones (including the small SE), and iPads in both
  orientations, in light and dark mode, before each release.
- On its own, the Bible reader's "couldn't load" message now says to check this device is online.

## 0.3.0

**The phone and tablet apps work on their own**
- New first-launch choice: **On this device only** or **Connect to a Tolle server** (switch any time in
  Settings → Account).
- On its own, everything works on the phone or tablet with no computer or server: study notes and
  uploads (PDF, Word, text, images), passage study, insights, the study builder, calling, the Bible
  reader, the reading tracker and daily reminders.
- Choose the AI in Settings: a model running on the device (works offline after a one-off download),
  Ollama on your network, or ChatGPT, Gemini or Claude with your own API key.
- Everything stored on the device is encrypted (AES-256-GCM), and password-protected backups let you
  keep a copy or move to a new phone.
- The daily reading reminder is a phone notification, so it arrives even when Tolle is closed.

**Downloads named like LifeHub's**
- `Tolle-<v>-Android.apk`, `Tolle-<v>-iPhone-iPad-unsigned.ipa`, `Tolle-<v>-macOS-AppleSilicon.dmg`,
  `Tolle-<v>-macOS-Intel.dmg`, `Tolle-<v>-Windows-x64-Setup.exe`, `Tolle-<v>-Linux-…` and
  `Tolle-Server-<v>-…` for headless servers.
- Release by running **Actions → Build installers** with a version number; GitHub builds everything and
  publishes the release.

**Tasks**
- New **Tasks** screen (menu, and the pulse icon on phones) shows AI work in progress and finished, so
  nothing is lost if you leave the screen or put the app in the background.
- A message with an **Open** button appears when a task finishes while you're elsewhere.
- Tasks are kept across restarts; on-device AI tasks can be continued from the list.

**Other changes**
- The on-device AI library is included in the app instead of loading from the internet.
- Opening uploaded files and saving backups uses the share sheet in the phone apps.

## 0.2.0

**Install Tolle anywhere**
- Installers for Windows, macOS (Apple silicon and Intel) and Linux (AppImage and .deb, x64 and arm64).
  Everything Tolle needs is included – no Python or other downloads.
- A setup assistant asks how you want to use Tolle and does the rest: just this computer, this computer
  plus your phone, a server for several people (runs as a background service from start-up), Docker
  (here or on another machine), Home Assistant, or connecting to Tolle that's already running.
- It can install Ollama and download an AI model sized to your computer, or set up ChatGPT, Gemini or
  Claude, and it creates your account so Tolle opens ready to use.
- Headless servers: `install.sh` (Linux/macOS) and `install.ps1` (Windows) with a setup assistant in the
  terminal, and a `tolle-server` command for everything else.
- Android app (APK) and iPhone/iPad app; scan a code on the computer to connect a phone.
- The desktop app updates itself on Windows and Linux (AppImage).

**Easier to customise**
- Settings → Features: switch parts of Tolle on or off for everyone.
- Settings → AI instructions: change the wording Tolle gives the AI (tone, tradition, what each depth
  covers) without touching code.
- The code is split into a core and self-contained features, with a template and a developer guide for
  adding your own. Name, wording and colours live in two small files.

**Fixes**
- Docker installs now listen on the network, so they're reachable from outside the container.
- PDF pages are rendered with a bundled library (no Poppler needed).

## 0.1.1

- Fixed: AI studies could get stuck repeating a phrase (common with smaller local models). Tolle now
  sizes Ollama's context window to each request, asks Ollama to penalise repetition, stops a loop as
  soon as it starts, retries once, and never saves the repeated text.
- New: Settings → AI → Ollama context window and longest answer.
- The In-depth level no longer pushes models to pad their answers to a word count.

## 0.1.0

First release.

- Study notes: write, upload (single or bulk with grouping), OCR and AI transcription of images/scanned PDFs
- AI analysis comparing your notes with StudyLight, BibleStudyTools, BibleProject, Enduring Word and the Bible text
- Passage study with four intensity levels (Introduction, Study, Preach / Teach, In-depth)
- Insights on passages, topics and areas of life
- Study builder for groups, individuals, meetings, one-to-ones, youth, families and classes
- Calling discernment: optional self-assessment, guided prayer and reflection, summary
- Bible reader with automatic reading tracking, manual logging, streaks and daily reminders
- Time in the YouVersion app via Home Assistant Companion sensors (Android) or Shortcuts (iPhone); share a passage to log it
- Study purposes from LifeHub (personal, home group, preaching, teaching, youth, word study, one-to-one)
- Device detection, per-device notifications and Home Assistant notify services
- AI providers: Ollama, OpenAI, Gemini, Anthropic, OpenAI-compatible and on-device (WebLLM); thinking mode toggle; per-request model choice
- Accounts with multiple users; all content encrypted at rest
