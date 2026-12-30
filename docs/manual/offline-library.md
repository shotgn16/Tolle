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
| **Dictionary words** | Entries from Easton's Bible Dictionary. Words from your own studies come first. |

Sites you added yourself in **Settings → Sources** are offered too.

**It takes a while.** Tolle asks each site for one page at a time with a pause in between. A whole book verse by verse can take from a few minutes to over an hour (John is about 45 minutes). On a server it carries on in the background. In the phone app it runs while Tolle is open and continues where it stopped. Pause, continue or change a download at any time.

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

## Good to know

- The storage limit is 500 MB. Downloads pause when it's reached; nothing is deleted. Before Tolle has saved a few pages from a site, sizes are estimates.
- On phones, downloads wait for Wi-Fi unless you allow mobile data in **Preferences**.
- Some sites ask not to have certain pages downloaded in bulk. Tolle respects that, leaves those pages out and says so. Studies can still read them online.
- *Nothing on the site* is normal for the Church Fathers, who didn't comment on every verse.
- **Backups:** a phone's own backup includes the list of what you keep, not the pages, so they download again after a restore. Texts you edited, and page histories, aren't in it. On a server and in Home Assistant, the library is part of the data folder, so backups grow with it.
- This is for your own personal study. Many commentaries are in the public domain, but some, such as Enduring Word and BibleProject, are not: please don't pass on copies.
