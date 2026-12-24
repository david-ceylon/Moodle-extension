package fr.moodleplus.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.app.DownloadManager;
import android.content.Context;
import android.database.Cursor;
import android.os.Build;
import android.os.Environment;
import android.util.Log;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** "Download all" on a real Android: its download manager, its storage and the bridge with the interface. */
@RunWith(AndroidJUnit4.class)
public class DownloadsTest {

    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final String folder = "Moodle+/Test " + System.nanoTime();
    private final File directory = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), folder);
    private FakeMoodle moodle;

    @Before
    public void start() throws Exception {
        moodle = new FakeMoodle();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            for (String permission : new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE, Manifest.permission.READ_EXTERNAL_STORAGE }) {
                InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(context.getPackageName(), permission);
            }
        }
    }

    @After
    public void stop() throws Exception {
        moodle.close();
    }

    private BulkDownload.Item item(int number, String path, int size) {
        return new BulkDownload.Item(moodle.url("/file/" + number + "?size=" + size), path, size);
    }

    private BulkDownload.Result run(List<BulkDownload.Item> items) throws Exception {
        return new BulkDownload(context).run(folder, items, (done, total) -> {});
    }

    private static void assertCounts(int saved, int failed, BulkDownload.Result r) {
        assertEquals("saved, failed, waiting (" + r.error + ")", saved + ", " + failed + ", 0", r.saved + ", " + r.failed + ", " + r.waiting);
    }

    private void assertContent(int number, int size, String path) throws Exception {
        File file = new File(directory, path);
        assertTrue(path + " is there", file.isFile());
        assertEquals(path, size, file.length());
        byte[] body = new byte[size];
        try (DataInputStream in = new DataInputStream(new FileInputStream(file))) {
            in.readFully(body);
        }
        assertArrayEquals(path, FakeMoodle.content(number, size), body);
    }

    @Test
    public void wholeCourse() throws Exception {
        String[] names = { "הרצאה 1 – מבוא.pdf", "C# 100% + more.pdf", "שבוע 2/תרגיל.pdf", "Week 3/Sub folder/notes.pdf", "no extension", "a.b/c" };
        List<BulkDownload.Item> items = new ArrayList<>();
        for (int i = 0; i < names.length; i++) items.add(item(i, names[i], 1000 + i));
        for (int i = names.length; i < 130; i++) items.add(item(i, "Files/file " + i + ".pdf", 20000 + i));
        items.add(item(130, "Files/big.pdf", 6_000_000));
        items.add(new BulkDownload.Item(moodle.url("/missing"), "missing.pdf", 10));
        items.add(new BulkDownload.Item(moodle.url("/refused"), "refused.pdf", 10));

        List<Integer> progress = new ArrayList<>();
        BulkDownload.Result r = new BulkDownload(context).run(folder, items, (done, total) -> progress.add(done));
        assertCounts(131, 2, r);
        assertEquals(Integer.valueOf(items.size()), progress.get(progress.size() - 1));
        for (int i = 0; i < names.length; i++) {
            // Recent versions of Android complete a name without extension
            boolean completed = i >= 4 && new File(directory, names[i] + ".pdf").exists();
            assertContent(i, 1000 + i, completed ? names[i] + ".pdf" : names[i]);
        }
        assertEquals("one file per name", 1, new File(directory, "a.b").list().length);
        for (int i = names.length; i < 130; i++) assertContent(i, 20000 + i, "Files/file " + i + ".pdf");
        assertContent(130, 6_000_000, "Files/big.pdf");
        assertFalse(new File(directory, "missing.pdf").exists());
        assertFalse("an error of Moodle isn't kept as a file", new File(directory, "refused.pdf").exists());

        // Again: nothing is downloaded twice
        int before = moodle.requests.size();
        assertCounts(131, 0, run(items.subList(0, 131)));
        assertEquals(before, moodle.requests.size());
    }

    @Test
    public void neverReplacesAFile() throws Exception {
        List<BulkDownload.Item> items = new ArrayList<>();
        items.add(item(1, "sheet.pdf", 500));
        assertCounts(1, 0, run(items));
        items.set(0, item(2, "sheet.pdf", 700)); // updated by the teacher
        assertCounts(1, 0, run(items));
        assertContent(1, 500, "sheet.pdf");
        assertContent(2, 700, "sheet (2).pdf");
    }

    @Test
    public void touchedTwice() throws Exception {
        moodle.delayMs = 3000;
        ExecutorService threads = Executors.newFixedThreadPool(2);
        for (int round = 0; round < 4; round++) {
            String week = "Week " + round;
            List<BulkDownload.Item> items = new ArrayList<>();
            for (int i = 0; i < 3; i++) items.add(item(i, week + "/" + i + ".pdf", 100));
            moodle.requests.clear();
            Future<BulkDownload.Result> first = threads.submit(() -> run(items));
            Future<BulkDownload.Result> second = threads.submit(() -> run(items));
            assertCounts(3, 0, first.get());
            assertCounts(3, 0, second.get());
            String[] files = new File(directory, week).list();
            Arrays.sort(files);
            // Requests aren't the criterion: Android may start one of its downloads again (network that changes…)
            String details = Arrays.toString(files) + ", " + downloads(folder + "/" + week) + " downloads, requests " + moodle.requests;
            Log.i("MoodleTest", details);
            assertArrayEquals(details, new String[] { "0.pdf", "1.pdf", "2.pdf" }, files);
            assertEquals(details, 3, downloads(folder + "/" + week));
        }
        threads.shutdown();
    }

    /** Number of downloads given to Android for a folder. */
    private int downloads(String path) {
        DownloadManager manager = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
        int n = 0;
        try (Cursor c = manager.query(new DownloadManager.Query())) {
            while (c.moveToNext()) if (c.getString(c.getColumnIndexOrThrow(DownloadManager.COLUMN_DESCRIPTION)).startsWith(path + "/")) n++;
        }
        return n;
    }

    @Test
    public void calledByTheInterface() throws Exception {
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            waitFor(app, "!!(window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.Downloads)", "true");
            String files = "[{ url: '" + moodle.url("/file/7?size=300") + "', path: 'שבוע 1/a.pdf', size: 300 }, { url: '" + moodle.url("/missing") + "', path: 'b.pdf', size: 0 }]";
            evaluate(app,
                "window.steps = []; window.answer = '';" +
                "Capacitor.Plugins.Downloads.addListener('progress', function (p) { steps.push(p.id + ':' + p.done + '/' + p.total); });" +
                "Capacitor.Plugins.Downloads.save({ id: 'x', folder: '" + folder + "', files: " + files + " })" +
                ".then(function (r) { answer = [r.saved, r.failed, r.waiting].join(); }, function (e) { answer = 'error ' + e.message; });"
            );
            waitFor(app, "answer", "\"1,1,0\"");
            waitFor(app, "steps[steps.length - 1]", "\"x:2/2\"");
        }
        assertContent(7, 300, "שבוע 1/a.pdf");
    }

    private static String evaluate(ActivityScenario<MainActivity> app, String script) throws Exception {
        SynchronousQueue<String> answer = new SynchronousQueue<>();
        ExecutorService thread = Executors.newSingleThreadExecutor();
        app.onActivity((activity) -> {
            WebView view = activity.getBridge().getWebView();
            view.evaluateJavascript(script, (value) -> thread.execute(() -> {
                try {
                    answer.offer(String.valueOf(value), 10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }));
        });
        String value = answer.poll(10, TimeUnit.SECONDS);
        thread.shutdownNow();
        return value;
    }

    private static void waitFor(ActivityScenario<MainActivity> app, String script, String expected) throws Exception {
        String value = null;
        for (int i = 0; i < 120; i++) {
            value = evaluate(app, script);
            if (expected.equals(value)) return;
            Thread.sleep(500);
        }
        assertEquals(script, expected, value);
    }
}
