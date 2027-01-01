package app.caotang.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * FileOut (docs/architecture/mobile.md section 4, section 6.2): save through ACTION_CREATE_DOCUMENT, share through an
 * ACTION_SEND chooser, both over a cache file and the app FileProvider. Names and media types follow
 * mobile/src/file-out.ts; a staged body is streamed from its temp file, never held whole in memory.
 */
@CapacitorPlugin(name = "FileOut")
public class FileOutPlugin extends Plugin {

    private static final Pattern CALL_ID = Pattern.compile("^[a-f0-9-]{36}$");
    private static final Pattern MIME = Pattern.compile("^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$", Pattern.CASE_INSENSITIVE);
    private static final String OCTET_STREAM = "application/octet-stream";
    private static final int NAME_LIMIT = 120;
    private static final int INLINE_FILE_LIMIT = 8_388_608;
    /** The longest base64 `bytes` string that can decode to a file within INLINE_FILE_LIMIT (mobile/src/file-out.ts). */
    private static final int INLINE_FILE_BASE64_LIMIT = (INLINE_FILE_LIMIT * 4) / 3 + 8;
    private static final long MAX_STAGED_BYTES = 1024L * 1024L * 1024L;
    /** How many share directories are kept so a chooser's read grant for the last shares still resolves. */
    private static final int SHARE_DIRS_KEPT = 4;

    private static final class SavePending {
        final String name;
        final byte[] bytes;
        final File stagedFile;

        SavePending(String name, byte[] bytes, File stagedFile) {
            this.name = name;
            this.bytes = bytes;
            this.stagedFile = stagedFile;
        }
    }

    private ExecutorService executor;
    private SavePending pendingSave;

    @Override
    public void load() {
        executor = Executors.newSingleThreadExecutor();
        deleteRecursively(stageDir());
        deleteRecursively(outDir());
    }

    @Override
    protected void handleOnDestroy() {
        if (executor != null) executor.shutdownNow();
        // A save whose picker never answered leaves the slot taken; the next launch starts clean.
        synchronized (this) {
            pendingSave = null;
        }
    }

    @PluginMethod
    public void stage(PluginCall call) {
        String id = call.getString("id");
        if (id == null || !CALL_ID.matcher(id).matches()) {
            call.reject("invalid-request");
            return;
        }
        File file = stageFile(id);
        // A save in flight owns this stage and its picker may still be open, so a second caller must neither append to
        // it nor delete it.
        synchronized (this) {
            if (pendingSave != null && file.equals(pendingSave.stagedFile)) {
                call.reject("unavailable");
                return;
            }
        }
        // From here on the stage belongs to this call alone, and every refusal removes what earlier chunks left behind.
        String chunk = call.getString("chunk");
        if (chunk == null) {
            discard(file);
            call.reject("invalid-request");
            return;
        }
        byte[] bytes;
        try {
            bytes = Base64.decode(chunk, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            discard(file);
            call.reject("invalid-request");
            return;
        }
        long existing = file.exists() ? file.length() : 0;
        if (existing + bytes.length > MAX_STAGED_BYTES) {
            discard(file);
            call.reject("too-large");
            return;
        }
        try {
            File parent = file.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) throw new IOException("no stage directory");
            try (FileOutputStream out = new FileOutputStream(file, true)) {
                out.write(bytes);
            }
        } catch (IOException e) {
            discard(file);
            call.reject("unavailable");
            return;
        }
        JSObject reply = new JSObject();
        reply.put("size", existing + bytes.length);
        call.resolve(reply);
    }

    @PluginMethod
    public void save(PluginCall call) {
        // The staged body is resolved before anything else so every refusal below can delete it; a refusal must not
        // leave the bytes waiting in the cache until the next process start.
        boolean staged = Boolean.TRUE.equals(call.getData().opt("staged"));
        File stagedFile = null;
        if (staged) {
            String id = call.getString("id");
            if (id == null || !CALL_ID.matcher(id).matches()) {
                call.reject("invalid-request");
                return;
            }
            stagedFile = stageFile(id);
            if (!stagedFile.exists()) {
                call.reject("invalid-request");
                return;
            }
        }
        String name = call.getString("name");
        if (!isValidName(name)) {
            discard(stagedFile);
            call.reject("invalid-name");
            return;
        }
        String mime = mimeForName(name);
        if (!MIME.matcher(mime).matches()) {
            discard(stagedFile);
            call.reject("invalid-mime");
            return;
        }
        byte[] bytes = null;
        if (!staged) {
            String encoded = call.getString("bytes");
            if (encoded == null) {
                call.reject("invalid-request");
                return;
            }
            // Measured before it is decoded, so a huge string is refused without being allocated.
            if ((long) encoded.length() > INLINE_FILE_BASE64_LIMIT) {
                call.reject("too-large");
                return;
            }
            try {
                bytes = Base64.decode(encoded, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                call.reject("invalid-request");
                return;
            }
            if (bytes.length > INLINE_FILE_LIMIT) {
                call.reject("too-large");
                return;
            }
        }
        final SavePending pending;
        synchronized (this) {
            if (pendingSave != null) {
                // A second call while a save is in flight must not delete the staged body that save owns: a retry with
                // the same id would otherwise remove the bytes the open chooser is about to write. A staged body no
                // pending save owns is still discarded.
                if (stagedFile == null || !stagedFile.equals(pendingSave.stagedFile)) discard(stagedFile);
                call.reject("unavailable");
                return;
            }
            pending = new SavePending(name, bytes, stagedFile);
            pendingSave = pending;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        getActivity().runOnUiThread(() -> {
            try {
                startActivityForResult(call, intent, "saveResult");
            } catch (Exception e) {
                // No picker on this device: nothing was written, the slot is free again and the staged bytes are gone.
                synchronized (this) {
                    if (pendingSave == pending) pendingSave = null;
                }
                cleanup(pending);
                call.reject("unavailable");
            }
        });
    }

    @ActivityCallback
    private void saveResult(PluginCall call, ActivityResult result) {
        SavePending pending;
        synchronized (this) {
            pending = pendingSave;
            pendingSave = null;
        }
        if (call == null) {
            cleanup(pending);
            return;
        }
        Uri uri = null;
        if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            uri = result.getData().getData();
        }
        if (uri == null || pending == null) {
            // The writer cancelled the dialog: nothing is written.
            JSObject reply = new JSObject();
            reply.put("saved", false);
            call.resolve(reply);
            cleanup(pending);
            return;
        }
        final Uri target = uri;
        final SavePending work = pending;
        executor.execute(() -> {
            try {
                try (OutputStream out = getContext().getContentResolver().openOutputStream(target)) {
                    if (out == null) throw new IOException("no output stream");
                    if (work.bytes != null) {
                        out.write(work.bytes);
                    } else if (work.stagedFile != null) {
                        try (InputStream in = new FileInputStream(work.stagedFile)) {
                            copy(in, out);
                        }
                    }
                    out.flush();
                }
                JSObject reply = new JSObject();
                reply.put("saved", true);
                call.resolve(reply);
            } catch (Exception e) {
                call.reject("unavailable");
            } finally {
                cleanup(work);
            }
        });
    }

    @PluginMethod
    public void share(PluginCall call) {
        // The staged body is resolved first so every refusal below can delete it (see save).
        boolean staged = Boolean.TRUE.equals(call.getData().opt("staged"));
        File stagedFile = null;
        if (staged) {
            String id = call.getString("id");
            if (id == null || !CALL_ID.matcher(id).matches()) {
                call.reject("invalid-request");
                return;
            }
            stagedFile = stageFile(id);
            if (!stagedFile.exists()) {
                call.reject("invalid-request");
                return;
            }
        }
        String name = call.getString("name");
        if (!isValidName(name)) {
            discard(stagedFile);
            call.reject("invalid-name");
            return;
        }
        String mime = mimeForName(name);
        if (!MIME.matcher(mime).matches()) {
            discard(stagedFile);
            call.reject("invalid-mime");
            return;
        }
        byte[] bytes = null;
        if (!staged) {
            String encoded = call.getString("bytes");
            if (encoded == null) {
                call.reject("invalid-request");
                return;
            }
            // Measured before it is decoded, so a huge string is refused without being allocated.
            if ((long) encoded.length() > INLINE_FILE_BASE64_LIMIT) {
                call.reject("too-large");
                return;
            }
            try {
                bytes = Base64.decode(encoded, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                call.reject("invalid-request");
                return;
            }
            if (bytes.length > INLINE_FILE_LIMIT) {
                call.reject("too-large");
                return;
            }
        }
        final String shareName = name;
        final String shareMime = mime;
        final byte[] inline = bytes;
        final File stagedBody = stagedFile;
        executor.execute(() -> {
            // One directory per share, so a second share of the same file name cannot overwrite the copy a live
            // chooser's read grant still points at; the oldest directories are pruned after each share.
            File shareDir = new File(outDir(), UUID.randomUUID().toString());
            File out = new File(shareDir, shareName);
            try {
                if (!shareDir.exists() && !shareDir.mkdirs()) throw new IOException("no cache directory");
                try (OutputStream stream = new FileOutputStream(out)) {
                    if (inline != null) {
                        stream.write(inline);
                    } else if (stagedBody != null) {
                        try (InputStream in = new FileInputStream(stagedBody)) {
                            copy(in, stream);
                        }
                    }
                }
                if (stagedBody != null) {
                    //noinspection ResultOfMethodCallIgnored
                    stagedBody.delete();
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(shareMime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.setClipData(ClipData.newUri(getContext().getContentResolver(), shareName, uri));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, shareName);
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().runOnUiThread(() -> {
                    JSObject reply = new JSObject();
                    try {
                        getActivity().startActivity(chooser);
                        reply.put("shared", true);
                        pruneShares(shareDir);
                    } catch (ActivityNotFoundException e) {
                        // Nothing opened it, so no grant points at the copy: remove it again.
                        deleteRecursively(shareDir);
                        reply.put("shared", false);
                    } catch (Exception e) {
                        deleteRecursively(shareDir);
                        reply.put("shared", false);
                    }
                    call.resolve(reply);
                });
            } catch (Exception e) {
                discard(stagedBody);
                deleteRecursively(shareDir);
                call.reject("unavailable");
            }
        });
    }

    private void cleanup(SavePending pending) {
        if (pending == null) return;
        discard(pending.stagedFile);
    }

    /** Removes a staged body a refused call no longer needs, so it does not wait in the cache until the next start. */
    private static void discard(File stagedFile) {
        if (stagedFile == null) return;
        //noinspection ResultOfMethodCallIgnored
        stagedFile.delete();
    }

    /** Removes the oldest share directories, keeping the newest SHARE_DIRS_KEPT including the one just shared. */
    private void pruneShares(File current) {
        File[] entries = outDir().listFiles();
        if (entries == null) return;
        Arrays.sort(entries, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        int kept = 1;
        for (File entry : entries) {
            if (entry.equals(current)) continue;
            if (kept < SHARE_DIRS_KEPT) {
                kept++;
                continue;
            }
            deleteRecursively(entry);
        }
    }

    /** The file name rule of mobile/src/file-out.ts: a plain name, no path, no control character. */
    static boolean isValidName(String name) {
        // trim(), not strip(): strip() is API 33 and the app's floor is API 29 (lintDebug NewApi).
        if (name == null || name.isEmpty() || name.length() > NAME_LIMIT || name.trim().isEmpty() || name.startsWith(".")) return false;
        for (int i = 0; i < name.length(); ) {
            int code = name.codePointAt(i);
            if (code < 0x20 || code == 0x7f || code == '/' || code == '\\') return false;
            i += Character.charCount(code);
        }
        return true;
    }

    /** The media type the Files app and the share sheet see, from the file extension; octet-stream when unknown. */
    static String mimeForName(String name) {
        int dot = name.lastIndexOf('.');
        if (dot <= 0 || dot == name.length() - 1) return OCTET_STREAM;
        String extension = name.substring(dot + 1).toLowerCase(Locale.ROOT);
        switch (extension) {
            case "md":
            case "markdown":
                return "text/markdown";
            case "txt":
                return "text/plain";
            case "csv":
                return "text/csv";
            case "json":
                return "application/json";
            case "html":
            case "htm":
                return "text/html";
            case "rtf":
                return "application/rtf";
            case "zip":
                return "application/zip";
            case "caotang":
                // Not application/zip: DocumentsUI appends ".zip" to an ACTION_CREATE_DOCUMENT title for a media
                // type whose extension is not the one the name carries (measured on API 36: "X.caotang" saved as
                // "X.caotang.zip"). octet-stream keeps the bundle's own name, as the desktop app writes it.
                return OCTET_STREAM;
            case "epub":
                return "application/epub+zip";
            case "docx":
                return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            case "pdf":
                return "application/pdf";
            case "png":
                return "image/png";
            case "jpg":
            case "jpeg":
                return "image/jpeg";
            case "svg":
                return "image/svg+xml";
            case "fountain":
            case "ink":
            case "fdx":
                return "text/plain";
            default:
                return OCTET_STREAM;
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[65536];
        int read;
        while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
    }

    private File stageDir() {
        return new File(new File(getContext().getCacheDir(), "file_out"), "stage");
    }

    private File outDir() {
        return new File(new File(getContext().getCacheDir(), "file_out"), "out");
    }

    private File stageFile(String id) {
        return new File(stageDir(), id);
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
