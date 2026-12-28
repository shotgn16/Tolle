package io.github.shotgn16.tolle.localai;

import android.app.DownloadManager;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.StatFs;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Model files on this phone. Each model is a file plus a small .json beside it with its details and state:
 * downloading | waiting | importing | checking | ready | error.
 *
 * Android's own download service does the downloading: it carries on when Tolle is closed, resumes after
 * a lost connection and shows a notification. Every finished file is checked before it can be used.
 */
final class ModelStore {

    private static final long SPARE = 500L * 1024 * 1024;   // always leave this much storage free

    private final Context context;
    private final File dir;
    private final DownloadManager downloads;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Set<String> busy = ConcurrentHashMap.newKeySet();

    ModelStore(Context context) {
        this.context = context;
        this.dir = context.getExternalFilesDir("models");
        this.downloads = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
    }

    static String checkId(String id) {
        if (id == null || !id.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,180}\\.(gguf|litertlm)")) {
            throw new IllegalArgumentException("That isn't a model file Tolle can use. It needs a .gguf or .litertlm file.");
        }
        return id;
    }

    File file(String id) {
        return new File(dir, checkId(id));
    }

    private File part(String id) {
        return new File(dir, checkId(id) + ".part");
    }

    private File sidecar(String id) {
        return new File(dir, checkId(id) + ".json");
    }

    long freeSpace() {
        return dir == null ? 0 : new StatFs(dir.getPath()).getAvailableBytes();
    }

    // ------------------------------------------------------------ list

    synchronized List<JSONObject> list() {
        List<JSONObject> out = new ArrayList<>();
        File[] files = dir == null ? null : dir.listFiles((d, n) -> n.endsWith(".json"));
        if (files == null) return out;
        for (File f : files) {
            JSONObject m = read(f);
            if (m == null) continue;
            refresh(m);
            out.add(m);
        }
        return out;
    }

    synchronized boolean ready(String id) {
        JSONObject m = read(sidecar(id));
        return m != null && "ready".equals(m.optString("state")) && file(id).exists();
    }

    private void refresh(JSONObject m) {
        String id = m.optString("id");
        String state = m.optString("state");
        try {
            if ("downloading".equals(state) || "waiting".equals(state)) {
                refreshDownload(id, m);
            } else if ("checking".equals(state) && !busy.contains(id)) {
                check(id);                       // the app was closed during the check
            } else if ("importing".equals(state)) {
                if (busy.contains(id)) m.put("received", part(id).length());
                else fail(id, m, "The import was interrupted. Remove it and import the file again.");
            } else if ("ready".equals(state) && !file(id).exists()) {
                fail(id, m, "The model file is missing. Remove it and download it again.");
            }
        } catch (JSONException ignored) {
            // values are plain strings and numbers
        }
    }

    private void refreshDownload(String id, JSONObject m) throws JSONException {
        DownloadManager.Query q = new DownloadManager.Query().setFilterById(m.optLong("download"));
        try (Cursor c = downloads.query(q)) {
            if (c == null || !c.moveToFirst()) {
                part(id).delete();
                fail(id, m, "The download was cancelled.");
                return;
            }
            int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            int reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
            m.put("received", c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)));
            if (status == DownloadManager.STATUS_SUCCESSFUL) {
                m.put("state", "checking");
                write(m);
                check(id);
            } else if (status == DownloadManager.STATUS_FAILED) {
                downloads.remove(m.optLong("download"));
                fail(id, m, why(reason));
            } else if (status == DownloadManager.STATUS_PAUSED) {
                m.put("state", "waiting");
                m.put("detail", reason == DownloadManager.PAUSED_QUEUED_FOR_WIFI ? "Waiting for Wi-Fi" : "Waiting for the connection");
            } else {
                m.put("state", "downloading");
            }
        }
    }

    private static String why(int reason) {
        switch (reason) {
            case DownloadManager.ERROR_INSUFFICIENT_SPACE: return "There isn't enough free storage for this model.";
            case 401:
            case 403: return "Hugging Face didn't allow this download. Some models need a free account: accept the licence on the model's page and add your access token.";
            case 404: return "This file is no longer on Hugging Face.";
            default: return "The download failed (" + reason + "). Check your connection and try again.";
        }
    }

    // ------------------------------------------------------------ download

    synchronized void download(JSONObject m, String token, boolean wifiOnly) throws IOException, JSONException {
        String id = checkId(m.getString("id"));
        if (dir == null) throw new IOException("This phone's storage isn't available right now.");
        JSONObject old = read(sidecar(id));
        if (old != null && !"error".equals(old.optString("state"))) throw new IOException("This model is already on your device, or on its way.");
        long size = m.optLong("size");
        if (size > 0 && freeSpace() < size + SPARE) {
            throw new IOException(String.format(java.util.Locale.ROOT, "Not enough free storage: this model needs %.1f GB and you have %.1f GB.", (size + SPARE) / 1e9, freeSpace() / 1e9));
        }
        String url = m.getString("url");
        if (!url.startsWith("https://")) throw new IOException("Models can only be downloaded over a secure connection.");
        if (token != null && !token.isEmpty()) url = signed(url, token);
        part(id).delete();
        DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url))
            .setTitle(m.optString("name", id))
            .setDescription("Tolle AI model")
            .setAllowedOverMetered(!wifiOnly)
            .setAllowedOverRoaming(false)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
            .setDestinationUri(Uri.fromFile(part(id)));
        m.put("download", downloads.enqueue(r));
        m.put("state", "downloading");
        m.put("received", 0);
        m.remove("error");
        write(m);
    }

    /** With a token, ask Hugging Face for the real file address first, so the token is never sent anywhere else. */
    private static String signed(String url, String token) throws IOException {
        for (int i = 0; i < 5; i++) {
            URL u = new URL(url);
            if (!u.getProtocol().equals("https")) throw new IOException("Models can only be downloaded over a secure connection.");
            if (!u.getHost().equals("huggingface.co")) return url;
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            try {
                c.setRequestMethod("HEAD");
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(20000);
                c.setReadTimeout(20000);
                c.setRequestProperty("Authorization", "Bearer " + token);
                int code = c.getResponseCode();
                if (code == 401 || code == 403) throw new IOException(why(code));
                String next = c.getHeaderField("Location");
                if (code < 300 || code >= 400 || next == null) return url;
                url = new URL(u, next).toString();
            } finally {
                c.disconnect();
            }
        }
        return url;
    }

    synchronized void remove(String id) {
        JSONObject m = read(sidecar(id));
        if (m != null && m.has("download")) downloads.remove(m.optLong("download"));
        part(id).delete();
        file(id).delete();
        sidecar(id).delete();
    }

    // ------------------------------------------------------------ import a file from the phone

    synchronized void importFile(Uri uri, String id, String name, long size) throws IOException, JSONException {
        checkId(id);
        if (dir == null) throw new IOException("This phone's storage isn't available right now.");
        if (sidecar(id).exists()) throw new IOException("A model with this name is already on your device.");
        if (size > 0 && freeSpace() < size + SPARE) throw new IOException("Not enough free storage to copy this model into Tolle.");
        JSONObject m = new JSONObject().put("id", id).put("name", name).put("size", size).put("imported", true).put("state", "importing");
        write(m);
        busy.add(id);
        worker.execute(() -> {
            try (InputStream in = context.getContentResolver().openInputStream(uri); FileOutputStream out = new FileOutputStream(part(id))) {
                if (in == null) throw new IOException("The file couldn't be opened.");
                byte[] buf = new byte[1 << 20];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (!sidecar(id).exists()) { part(id).delete(); return; }   // removed meanwhile
                    out.write(buf, 0, n);
                }
                out.getFD().sync();
                verify(id);
            } catch (Exception e) {
                part(id).delete();
                fail(id, read(sidecar(id)), e.getMessage());
            } finally {
                busy.remove(id);
            }
        });
    }

    // ------------------------------------------------------------ check a finished file

    private void check(String id) {
        if (!busy.add(id)) return;
        worker.execute(() -> {
            try {
                verify(id);
            } catch (Exception e) {
                part(id).delete();
                fail(id, read(sidecar(id)), e.getMessage());
            } finally {
                busy.remove(id);
            }
        });
    }

    private void verify(String id) throws Exception {
        JSONObject m = read(sidecar(id));
        if (m == null) return;
        File p = part(id);
        if (!p.exists() && file(id).exists()) {           // it was already moved into place
            finish(id, m);
            return;
        }
        long size = m.optLong("size");
        if (size > 0 && p.length() != size) throw new IOException("The file isn't complete. Please download it again.");
        String magic = id.endsWith(".gguf") ? "GGUF" : "LITERTLM";
        try (FileInputStream in = new FileInputStream(p)) {
            byte[] head = new byte[magic.length()];
            if (in.read(head) != head.length || !magic.equals(new String(head, StandardCharsets.US_ASCII))) {
                throw new IOException("This isn't a valid model file.");
            }
        }
        String want = m.optString("sha256");
        if (!want.isEmpty() && !want.equalsIgnoreCase(sha256(p))) throw new IOException("The file was damaged on the way. Please download it again.");
        synchronized (this) {
            if (!sidecar(id).exists()) { p.delete(); return; }
            if (!p.renameTo(file(id))) throw new IOException("The model couldn't be saved.");
            if (m.has("download")) downloads.remove(m.optLong("download"));    // clears the finished notification
            finish(id, m);
        }
    }

    private void finish(String id, JSONObject m) throws JSONException {
        m.remove("download");
        m.remove("url");
        m.remove("error");
        m.put("state", "ready");
        m.put("size", file(id).length());
        write(m);
    }

    private static String sha256(File f) throws Exception {
        MessageDigest d = MessageDigest.getInstance("SHA-256");
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[1 << 20];
            int n;
            while ((n = in.read(buf)) > 0) d.update(buf, 0, n);
        }
        StringBuilder s = new StringBuilder();
        for (byte b : d.digest()) s.append(String.format(java.util.Locale.ROOT, "%02x", b));
        return s.toString();
    }

    // ------------------------------------------------------------ the .json beside each model

    private synchronized void fail(String id, JSONObject m, String error) {
        if (m == null || !sidecar(id).exists()) return;
        try {
            m.put("state", "error");
            m.put("error", error == null ? "Something went wrong." : error);
            m.remove("download");
            write(m);
        } catch (JSONException ignored) {
            // plain strings
        }
    }

    private synchronized JSONObject read(File f) {
        if (!f.exists()) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) f.length()];
            int off = 0;
            int n;
            while (off < b.length && (n = in.read(b, off, b.length - off)) > 0) off += n;
            return new JSONObject(new String(b, 0, off, StandardCharsets.UTF_8));
        } catch (IOException | JSONException e) {
            return null;
        }
    }

    private synchronized void write(JSONObject m) {
        File f = sidecar(m.optString("id"));
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(m.toString().getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            return;
        }
        tmp.renameTo(f);
    }
}
