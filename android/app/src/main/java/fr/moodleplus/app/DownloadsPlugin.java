package fr.moodleplus.app;

import android.Manifest;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** "Download all" for the interface (see saveMany in web-bridge.js). */
@CapacitorPlugin(
    name = "Downloads",
    permissions = @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE, Manifest.permission.READ_EXTERNAL_STORAGE })
)
public class DownloadsPlugin extends Plugin {

    private final ExecutorService worker = Executors.newCachedThreadPool();

    /** save({ id, folder, files: [{ url, path, size }] }) → { saved, failed, waiting }, with "progress" events { id, done, total }. */
    @PluginMethod
    public void save(PluginCall call) {
        // Up to Android 9, writing to the Downloads folder needs a permission
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storageAnswer");
        } else {
            start(call);
        }
    }

    @PermissionCallback
    private void storageAnswer(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) start(call);
        else call.reject("[storageDenied] Storage refused: allow it in the settings of Moodle+.");
    }

    private void start(PluginCall call) {
        worker.execute(() -> {
            try {
                String id = call.getString("id", "");
                BulkDownload.Result r = new BulkDownload(getContext()).run(call.getString("folder", "Moodle+"), files(call.getArray("files")), (done, total) ->
                    notifyListeners("progress", new JSObject().put("id", id).put("done", done).put("total", total))
                );
                if (r.saved == 0 && r.waiting == 0 && r.failed > 0) call.reject("[fileRefused] " + r.error);
                else call.resolve(new JSObject().put("saved", r.saved).put("failed", r.failed).put("waiting", r.waiting));
            } catch (InterruptedException e) {
                call.reject("[cancelled] Moodle+ was closed");
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()), e);
            }
        });
    }

    private static List<BulkDownload.Item> files(JSArray list) throws JSONException {
        List<BulkDownload.Item> items = new ArrayList<>();
        for (int i = 0; list != null && i < list.length(); i++) {
            JSONObject f = list.getJSONObject(i);
            items.add(new BulkDownload.Item(f.getString("url"), f.getString("path"), f.optLong("size")));
        }
        return items;
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdownNow(); // Android finishes the downloads on its own
    }
}
