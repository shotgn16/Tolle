# Offline library

Keep Bible text, commentaries, the Church Fathers, original languages and dictionary entries, so you can read and study without a connection. Open **Offline library** in the menu.

**Where it's kept.** In the phone or tablet app set to *On this device only*, on that phone or tablet. When you use Tolle through a server (a computer, Docker or Home Assistant), on that server, in your own account: your phone then needs to reach the server, but the server doesn't need the internet. Either way it's encrypted.

## What gets saved

**Books you study often** are saved for you. "Often" is three times in 30 days: chapters you read, and studies, questions and notes that mention the book. Tolle tells you when it starts one, saves the chapters you use most first, and skips anything that wouldn't fit your storage limit. If you remove a book, it isn't saved automatically again. In **Preferences** you can have Tolle suggest books instead, or do nothing.

**Anything else you choose**, in **Browse & add**:

| | |
|---|---|
| **Books** | See what each site has for a book, how many pages and roughly how big, then tick the sites and chapters you want. |
| **Whole Bibles** | Ten English translations. Each is a single download from the [open-bibles](https://github.com/seven1m/open-bibles) project, because bible-api.com asks apps not to download whole Bibles through it. |
| **Words** | Entries from Easton's and Smith's Bible Dictionaries, Torrey's Topical Textbook, Nave's Topical Bible and OpenBible.info's passages by topic. Words from your own studies come first. |
| **Your files** | Your own PDFs, Word documents and text files. See [below](#your-own-files). |

Sites you added yourself in **Settings → Sources** are offered too.

**It takes a while.** Tolle asks each site for one page at a time with a pause in between. A whole book verse by verse can take from a few minutes to over an hour (John is about 45 minutes). On a server it carries on in the background. Pause, continue or change a download at any time.

**On a phone or tablet running on its own:**

- **Android:** downloads carry on when you switch to another app or turn the screen off. A small *Tolle is working* notification shows meanwhile. Swipe Tolle away in the list of recent apps to stop. Android allows about six hours of this a day.
- **iPhone and iPad:** iOS pauses an app about half a minute after you leave it, and apps can't change that. Keep Tolle open for a big download, or come back to it: it continues where it stopped.

**New sources.** When an update adds sources, the **Saved** tab offers to add them to the books you already keep.

## Choosing several at once

Tap **Select**, or press and hold a row. Tick what you want, or tap **Select all**, then choose from the bar at the bottom:

| Where | What you can do |
|---|---|
| **Saved** | Pause, continue, check for changes, remove |
| **Inside a download** | Delete pages. Pick a site or chapter first to narrow the list; **Select all** then offers every page that matches, not just the 100 shown |
| **Changes** | Keep mine, use online text |
| **Your files** | Delete, show in Study notes |

Pages you delete from a download aren't downloaded again. **Bring back** at the top of that download gets them again, but not texts you edited yourself. A page that another download uses too stays saved there.

Study notes, passage studies, insights, study plans, questions, conversations and reflections work the same way.

## Your own files

**Browse & add → Your files → Add files.** Tolle reads the text once, keeps its own encrypted copy, and only uses that copy from then on. Your original isn't touched, so you can move or delete it. **Export** gives any file back exactly as you added it.

You can add many at once. A progress box counts how many are **waiting**, **being read** and **done**, and **Show each file** lists the result for every one. It carries on when you use the rest of Tolle, and in the background on Android. Don't swipe Tolle away until it's finished: files still waiting would have to be added again.

These files have their own list and don't appear under **Study notes**. When you add a note to one, or have it analysed, it becomes a study note too. **Show in Study notes** and **Move to Your files** at the top of a file's page move it yourself.

When you study a passage or a word, Tolle finds the parts of your files that mention it and gives them to the AI with the other sources. The note lists each file it used. Turn this off with **Use my files in studies**.

A scanned PDF is a picture of a page, so there's no text to find. Open the file's study and choose **Transcribe with AI** (needs an AI that can see images; it reads the first eight pages).

## Which text is used

Your saved copy comes first. You always see which one it was:

- the Bible reader says *Your saved copy*, *A recent copy* or *From bible-api.com, just now* under the chapter;
- every AI note lists its sources, each marked as your saved copy, a recent copy or online.

In **Preferences** you can choose **The website first** (your copy is used when there's no connection) or **Only my saved copies**.

## Changes on the sites

**Nothing saved is replaced unless you say so.** Every three months (or monthly, or only when you ask), Tolle compares your copies with the sites. Press **Check for changes** on a download or a page to do it now.

Differences are listed under **Changes**. **See what changed** marks the words. Then choose:

- **Use online text**: your old text moves to the page's history.
- **Keep mine**: nothing changes, and you aren't asked about that same change again.

If a site takes a page down, your copy stays.

## Editing and history

Open any saved page to read it, check it, or **Edit** it. In Bible text, keep one verse on each line starting with its reference. Each page keeps its earlier texts (ten, unless you change it): **Compare or restore** shows the difference and brings one back. The **History** tab lists every decision, edit and restore.

## Keep a copy you can open without Tolle

*Phone and tablet app running on its own.* **Preferences → Keep a copy I can open without Tolle** writes your notes and saved pages as ordinary web pages, and keeps them up to date. Open **Contents** to see everything.

- **Android:** in **Documents → Tolle**. They stay if you remove Tolle.
- **iPhone and iPad:** in **Files → On My iPhone → Tolle**. iOS deletes them with the app, so copy them elsewhere first.

These copies **aren't encrypted**, so it's off until you turn it on. Tolle never reads them back: changing or deleting them changes nothing in Tolle.

## Move your library to another phone

**Preferences → Move your library → Save a copy** makes one encrypted file with every saved page, your edits and their history. On the other phone (or after reinstalling), choose **Load a copy** and enter the same password. It only adds pages, and never replaces one you have. Your notes and settings are in the ordinary backup in **Settings → Account**.

## Good to know

- The storage limit is 500 MB. Downloads pause when it's reached; nothing is deleted. Before Tolle has saved a few pages from a site, sizes are estimates.
- On phones, downloads wait for Wi-Fi unless you allow mobile data in **Preferences**.
- Some sites ask not to have certain pages downloaded in bulk. Tolle respects that, leaves those pages out and says so. Studies can still read them online.
- *Nothing on the site* is normal for the Church Fathers, who didn't comment on every verse.
- **Backups:** a phone's own backup includes the list of what you keep, not the pages, so they download again after a restore. Texts you edited, and page histories, aren't in it: use **Save a copy** above for those. Your own files are in the backup. On a server and in Home Assistant, the library is part of the data folder, so backups grow with it.
- This is for your own personal study. Many commentaries are in the public domain, but some, such as Enduring Word and BibleProject, are not: please don't pass on copies.
