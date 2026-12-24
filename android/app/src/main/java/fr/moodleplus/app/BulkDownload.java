package fr.moodleplus.app;

import android.app.DownloadManager;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Downloads many files into the Downloads folder of the phone, with the download manager of Android:
 * it goes on when the app is closed, resumes after a network cut and shows its own progress notification.
 */
final class BulkDownload {

    static final class Item {

        final String url;
        final String path; // inside the folder, without anything unsafe (see planFiles in moodle-client.js)
        final long size; // 0: unknown

        Item(String url, String path, long size) {
            this.url = url;
            this.path = path;
            this.size = size;
        }
    }

    static final class Result {

        int saved; // including the files that were already there
        int failed;
        int waiting; // nothing moves any more (no network…): Android goes on with them later
        String error = "";
    }

    interface Progress {
        void update(int done, int total);
    }

    private static final Object ENQUEUE = new Object();
    private static final int ACTIVE = DownloadManager.STATUS_PENDING | DownloadManager.STATUS_RUNNING | DownloadManager.STATUS_PAUSED;
    private static final int QUERY_SIZE = 100; // identifiers per query: SQLite limits them
    private static final long POLL_MS = 700;
    private static final long STALLED_MS = 90_000;

    private final DownloadManager manager;

    BulkDownload(Context context) {
        manager = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
    }

    /** Returns when everything is finished or stuck. A file that fails doesn't stop the others. */
    Result run(String folder, List<Item> items, Progress progress) throws InterruptedException {
        Result result = new Result();
        Set<Long> left = new HashSet<>();
        synchronized (ENQUEUE) {
            Map<String, Long> active = activeDownloads();
            Set<String> taken = new HashSet<>();
            for (Item item : items) {
                try {
                    Long id = enqueue(folder, item, active, taken);
                    if (id == null) result.saved++;
                    else left.add(id);
                } catch (RuntimeException e) { // address or folder refused by Android
                    result.failed++;
                    result.error = String.valueOf(e.getMessage());
                }
            }
        }

        long lastBytes = -1;
        long lastMove = SystemClock.elapsedRealtime();
        progress.update(items.size() - left.size(), items.size());
        while (!left.isEmpty()) {
            Thread.sleep(POLL_MS);
            int before = left.size();
            long bytes = check(left, result);
            if (left.size() != before) progress.update(items.size() - left.size(), items.size());
            if (left.size() != before || bytes != lastBytes) lastMove = SystemClock.elapsedRealtime();
            else if (SystemClock.elapsedRealtime() - lastMove > STALLED_MS) break;
            lastBytes = bytes;
        }
        result.waiting = left.size();
        return result;
    }

    /**
     * Identifier of the download, or null if the file is already there (same size). Never replaces a file: "name (2).pdf".
     * A file that is still being downloaded (button touched again, app restarted meanwhile) isn't downloaded twice.
     */
    private Long enqueue(String folder, Item item, Map<String, Long> active, Set<String> taken) {
        File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        int slash = item.path.lastIndexOf('/');
        int dot = item.path.lastIndexOf('.');
        String base = dot > slash + 1 ? item.path.substring(0, dot) : item.path;
        String extension = item.path.substring(base.length());
        for (int n = 1; ; n++) {
            String path = folder + "/" + base + (n == 1 ? "" : " (" + n + ")") + extension;
            if (taken.contains(key(path))) continue;
            Long running = active.get(key(path));
            File file = new File(downloads, path);
            if (running == null && extension.isEmpty() && savedWithExtension(file, item.size)) return null;
            boolean exists = running == null && file.exists();
            if (exists && (item.size <= 0 || file.length() != item.size)) continue;
            taken.add(key(path));
            if (running != null) return running;
            if (exists) return null;
            return manager.enqueue(
                new DownloadManager.Request(Uri.parse(item.url))
                    .setDestinationUri(Uri.fromFile(file)) // Android creates the folders
                    .setTitle(file.getName())
                    .setDescription(path) // also identifies the file in activeDownloads()
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE) // only while it downloads: not one per finished file
            );
        }
    }

    /** Android adds the extension that a name lacks ("notes" → "notes.pdf"). */
    private static boolean savedWithExtension(File file, long size) {
        File[] found = file.getParentFile().listFiles((dir, name) -> name.startsWith(file.getName() + ".") && name.indexOf('.', file.getName().length() + 1) < 0);
        if (found == null || size <= 0) return false;
        for (File f : found) if (f.length() == size) return true;
        return false;
    }

    /** The storage of Android ignores case. */
    private static String key(String path) {
        return path.toLowerCase(Locale.ROOT);
    }

    private Map<String, Long> activeDownloads() {
        Map<String, Long> active = new HashMap<>();
        try (Cursor c = manager.query(new DownloadManager.Query().setFilterByStatus(ACTIVE))) {
            while (c != null && c.moveToNext()) {
                String path = c.getString(c.getColumnIndexOrThrow(DownloadManager.COLUMN_DESCRIPTION));
                if (path != null) active.put(key(path), c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_ID)));
            }
        }
        return active;
    }

    /** Takes the finished downloads out of `left` and counts them. Returns the bytes received by the others. */
    private long check(Set<Long> left, Result result) {
        long bytes = 0;
        List<Long> ids = new ArrayList<>(left);
        for (int from = 0; from < ids.size(); from += QUERY_SIZE) {
            List<Long> part = ids.subList(from, Math.min(from + QUERY_SIZE, ids.size()));
            Set<Long> gone = new HashSet<>(part);
            long[] filter = new long[part.size()];
            for (int i = 0; i < filter.length; i++) filter[i] = part.get(i);
            try (Cursor c = manager.query(new DownloadManager.Query().setFilterById(filter))) {
                if (c == null) continue; // busy: next time
                while (c.moveToNext()) {
                    long id = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_ID));
                    int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                    gone.remove(id);
                    if ((status & ACTIVE) != 0) {
                        bytes += c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                        continue;
                    }
                    String error = status == DownloadManager.STATUS_FAILED ? "error " + c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)) : moodleError(c, id);
                    left.remove(id);
                    if (error == null) {
                        result.saved++;
                    } else {
                        result.failed++;
                        result.error = error;
                        manager.remove(id); // also deletes what was received
                    }
                }
            }
            for (long id : gone) { // cancelled from the notification
                left.remove(id);
                result.failed++;
                result.error = "cancelled";
            }
        }
        return bytes;
    }

    /** Access refused, file deleted…: Moodle may answer with a small JSON error instead of the file. */
    private String moodleError(Cursor c, long id) {
        String type = c.getString(c.getColumnIndexOrThrow(DownloadManager.COLUMN_MEDIA_TYPE));
        long size = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
        if (type == null || !type.contains("json") || size > 5000) return null;
        try (ParcelFileDescriptor file = manager.openDownloadedFile(id); InputStream in = new FileInputStream(file.getFileDescriptor())) {
            byte[] body = new byte[5000];
            int length = 0;
            for (int n; length < body.length && (n = in.read(body, length, body.length - length)) > 0; ) length += n;
            JSONObject json = new JSONObject(new String(body, 0, length, "UTF-8"));
            return json.has("errorcode") ? json.optString("error", json.optString("errorcode")) : null;
        } catch (IOException | JSONException e) {
            return null; // a real JSON file
        }
    }
}
