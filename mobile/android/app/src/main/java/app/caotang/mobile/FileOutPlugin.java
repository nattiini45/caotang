package app.caotang.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * FileOut (docs/architecture/mobile.md section 4, section 6.2): save through ACTION_CREATE_DOCUMENT, share through an
 * ACTION_SEND chooser, both over a cache file and the app FileProvider. Names and media types follow
 * mobile/src/file-out.ts; a staged body is streamed from its temp file, never held whole in memory.
 *
 * A stage id is owned (claimed) by the one call that is working on it: a stage call while it validates and appends, a
 * save or share from the moment it takes the id until its cleanup, and a pending save for the whole life of the
 * picker and the asynchronous copy. Any other call on a claimed id is refused without touching its bytes.
 *
 * A save is persisted under cache/file_out/pending/<generation> (a private source holding exactly the bytes and a
 * small metadata file) before the picker opens, so a result that comes back to a recreated activity still has the
 * bytes to write. Every save owns one generation directory and only ever removes that one, so a call still running on
 * a destroyed instance can neither take a newer save's bytes nor delete them. Once a destination is accepted those
 * bytes are moved into a directory of their own under cache/file_out/writing and the generation is removed, so no
 * other instance can take them or remove them while they are being copied.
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
    /** The size of one staged chunk (apps/desktop/src/mobile/rules.ts STAGE_CHUNK_BYTES). */
    private static final int STAGE_CHUNK_BYTES = 1_048_576;
    /** The longest base64 chunk `stage` accepts; a longer string is refused on its length before anything is decoded. */
    private static final int STAGE_CHUNK_BASE64_LIMIT = (STAGE_CHUNK_BYTES * 4) / 3 + 8;
    private static final long MAX_STAGED_BYTES = 1024L * 1024L * 1024L;
    /** How many share directories are kept so a chooser's read grant for the last shares still resolves. */
    private static final int SHARE_DIRS_KEPT = 4;
    /** How long a share copy may wait in the cache for a receiving app that opens its grant late (24 hours). */
    private static final long SHARE_MAX_AGE_MS = 24L * 60L * 60L * 1000L;
    /** How long a persisted pending save may wait for its result before a later launch prunes it (24 hours). */
    private static final long PENDING_MAX_AGE_MS = 24L * 60L * 60L * 1000L;
    private static final int PENDING_META_LIMIT = 65536;
    /** The writer directories this process is copying from right now; a later instance never prunes one of these. */
    private static final Set<String> ACTIVE_WRITERS = ConcurrentHashMap.newKeySet();
    /** The pending generations an instance of this process owns right now, by owner; a later instance never prunes one of these. */
    private static final Map<String, FileOutPlugin> ACTIVE_PENDING = new ConcurrentHashMap<>();

    private static final class SavePending {
        final String name;
        final String mime;
        /** The inline body while it is still in memory; null for a staged save and for a restored one. */
        final byte[] bytes;
        /** This save's own directory under cache/file_out/pending; no other save writes into it or removes it. */
        final File dir;
        /** The name of that directory, the generation this pending is registered under. */
        final String generation;
        /** The staged id this pending save owns, or null for an inline save. */
        final String id;
        /** The claim token of this pending's id. */
        final Object owner;
        final long createdAt;
        final long size;
        /** True when a fresh instance read this pending back from disk, not one this instance opened the picker for. */
        final boolean restored;
        /** True once a picker was started for this save, by this instance or by the one a restored pending came from. */
        volatile boolean launched;

        SavePending(String name, String mime, byte[] bytes, File dir, String id, Object owner, long createdAt, long size, boolean restored) {
            this.name = name;
            this.mime = mime;
            this.bytes = bytes;
            this.dir = dir;
            this.generation = dir.getName();
            this.id = id;
            this.owner = owner;
            this.createdAt = createdAt;
            this.size = size;
            this.restored = restored;
            // A restored pending's picker was started by the instance that persisted it, and may still be in front.
            this.launched = restored;
        }

        /** The private source file holding exactly the bytes to write (<dir>/body). */
        File bodyFile() {
            return new File(dir, "body");
        }
    }

    private ExecutorService executor;
    private SavePending pendingSave;
    /** True once this instance's bridge has been destroyed, so no picker or chooser can be shown from it any more. */
    private volatile boolean destroyed = false;
    /** Stage ids owned right now: by a stage call, a share copy, a save being set up, or a pending save. */
    private final Map<String, Object> claimedIds = new HashMap<>();
    private volatile boolean resultWriting = false;
    /** True once this instance's activity has resumed, so a pending restored by load() can be superseded by a new save. */
    private volatile boolean resumedOnce = false;

    @Override
    public void load() {
        executor = Executors.newSingleThreadExecutor(runnable -> {
            Thread thread = new Thread(runnable, "caotang-file-out");
            thread.setDaemon(true);
            return thread;
        });
        // Restore the newest pending save before pruning anything: the activity can be destroyed while the picker is in
        // front ("Don't keep activities"), and the result then arrives in a recreated activity that must still find
        // the bytes and the destination name.
        SavePending restored = readPending();
        synchronized (this) {
            if (restored != null && System.currentTimeMillis() - restored.createdAt > PENDING_MAX_AGE_MS) {
                // A persisted pending save is kept for at most PENDING_MAX_AGE_MS (24 hours): a picker the writer left
                // open, or a result the system never delivers, must not hold its bytes or the save slot forever. While
                // it is kept, its own files are never pruned; and once this instance has resumed, a new save supersedes
                // it (see save), so a lost result does not lock the writer out until the age rule prunes it.
                deleteRecursively(restored.dir);
                restored = null;
            }
            if (restored != null) {
                pendingSave = restored;
                ACTIVE_PENDING.put(restored.generation, this);
                if (restored.id != null) claimedIds.put(restored.id, restored.owner);
            }
            prunePendingGenerations(restored);
        }
        pruneStale(restored);
    }

    /** Removes what a fresh launch no longer needs: staged files, old share copies and writers that ended with their process. */
    private void pruneStale(SavePending restored) {
        File[] staged = stageDir().listFiles();
        if (staged != null) {
            for (File entry : staged) {
                if (restored != null && restored.id != null && entry.getName().equals(restored.id)) continue;
                deleteRecursively(entry);
            }
        }
        pruneOldShares();
        pruneFinishedWriters();
    }

    /**
     * Removes every pending generation a fresh launch no longer needs: the newest one is what it restores, and one an
     * instance of this process still owns is never removed, so a save another instance is writing cannot lose its bytes.
     */
    private void prunePendingGenerations(SavePending keep) {
        File[] generations = pendingDir().listFiles();
        if (generations == null) return;
        for (File entry : generations) {
            if (keep != null && entry.getName().equals(keep.generation)) continue;
            if (ACTIVE_PENDING.containsKey(entry.getName())) continue;
            deleteRecursively(entry);
        }
    }

    /**
     * Removes the share copies a fresh launch no longer needs. The newest few are kept, so a chooser's read grant still
     * resolves when the receiving app opens it after the sending activity was recreated; one older than
     * SHARE_MAX_AGE_MS is removed even when it is among the newest.
     */
    private void pruneOldShares() {
        File[] shares = outDir().listFiles();
        if (shares == null) return;
        Arrays.sort(shares, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        long now = System.currentTimeMillis();
        int kept = 0;
        for (File entry : shares) {
            if (kept < SHARE_DIRS_KEPT && now - entry.lastModified() <= SHARE_MAX_AGE_MS) {
                kept++;
                continue;
            }
            deleteRecursively(entry);
        }
    }

    /**
     * Removes the writer directories of copies that ended with their process. A directory this process is still copying
     * from is kept, so an activity recreated while a write is in flight cannot pull the bytes out from under it.
     */
    private void pruneFinishedWriters() {
        File[] writers = writingDir().listFiles();
        if (writers == null) return;
        for (File entry : writers) {
            if (ACTIVE_WRITERS.contains(entry.getName())) continue;
            deleteRecursively(entry);
        }
    }

    /**
     * The pending save and its bytes live in cache/file_out/pending, not in the instance-state Bundle: an inline body
     * can be up to 8 MiB and would exceed the Binder transaction limit. Returning null keeps the call out of the saved
     * state; a result that arrives in a recreated activity therefore carries no call, and saveResult writes from the
     * restored pending without reporting to a page that no longer exists.
     */
    @Override
    protected Bundle saveInstanceState() {
        return null;
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) {
            // A destroyed instance can neither show a picker nor write. A pending whose picker was started keeps its
            // own generation on disk, which the next instance restores; one whose picker was never started can get no
            // result at all, so its generation leaves the cache now instead of waiting for the next launch.
            destroyed = true;
            SavePending pending = pendingSave;
            pendingSave = null;
            if (pending != null) {
                if (pending.launched) ACTIVE_PENDING.remove(pending.generation, this);
                else finishPending(pending);
            }
        }
        ExecutorService pool = executor;
        // An orderly shutdown: an accepted result's write runs to completion on this instance's daemon thread, and a
        // share still queued sees this instance is destroyed and refuses with its cleanup. Nothing is left idle behind.
        if (pool != null) pool.shutdown();
    }

    /**
     * Whether no picker or chooser can be shown from this instance. Capacitor's bridge keeps the activity it was
     * built with after the platform destroys it, so a null check says nothing; the activity's own state and this
     * instance's destroy callback do.
     */
    private boolean activityGone(Activity activity) {
        return destroyed || activity == null || activity.isDestroyed() || activity.isFinishing();
    }

    /**
     * A pending restored by load() belongs to an activity that was destroyed while the picker was in front. A result
     * that is still coming is delivered before this instance resumes (the activity result registry dispatches on
     * start); so once this instance has resumed without a result write in flight, the picker can no longer be in
     * front and a new save may supersede the restored pending instead of being refused until it is pruned.
     */
    @Override
    protected void handleOnResume() {
        resumedOnce = true;
    }

    @PluginMethod
    public void stage(PluginCall call) {
        String id = call.getString("id");
        if (id == null || !CALL_ID.matcher(id).matches()) {
            call.reject("invalid-request");
            return;
        }
        File file = stageFile(id);
        // Claim the id before any validation that could delete bytes: a pending save, a share copy in flight or
        // another call owns it, so a second caller must neither append to it nor remove it.
        Object owner = new Object();
        if (!claim(id, owner)) {
            call.reject("unavailable");
            return;
        }
        // From here on this call owns the id, and every refusal removes what earlier chunks wrote before releasing it.
        try {
            Object offsetRaw = call.getData().opt("offset");
            Long offset = nonNegativeInteger(offsetRaw);
            long existing = file.exists() ? file.length() : 0;
            if (offset == null || offset != existing) {
                discard(file);
                call.reject("invalid-request");
                return;
            }
            String chunk = call.getString("chunk");
            if (chunk == null) {
                discard(file);
                call.reject("invalid-request");
                return;
            }
            // Measured before it is decoded, so an oversized chunk is refused without being allocated.
            if ((long) chunk.length() > STAGE_CHUNK_BASE64_LIMIT) {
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
            if (bytes.length > STAGE_CHUNK_BYTES) {
                discard(file);
                call.reject("invalid-request");
                return;
            }
            long next = existing + bytes.length;
            if (next > MAX_STAGED_BYTES) {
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
            // The file must hold exactly every chunk accepted so far before the caller is told its size; a short
            // write would leave a backup that looks staged and saves unreadable.
            if (file.length() != next) {
                discard(file);
                call.reject("unavailable");
                return;
            }
            JSObject reply = new JSObject();
            reply.put("size", next);
            call.resolve(reply);
        } finally {
            release(id, owner);
        }
    }

    @PluginMethod
    public void discard(PluginCall call) {
        String id = call.getString("id");
        if (id == null || !CALL_ID.matcher(id).matches()) {
            call.reject("invalid-request");
            return;
        }
        if (isClaimed(id)) {
            // A pending save (picker open or restored), a share copy or a save being set up owns this id: nothing is
            // deleted underneath that call, and the caller is told the id is unavailable.
            call.reject("unavailable");
            return;
        }
        discard(stageFile(id));
        JSObject reply = new JSObject();
        reply.put("discarded", true);
        call.resolve(reply);
    }

    @PluginMethod
    public void save(PluginCall call) {
        boolean staged = Boolean.TRUE.equals(call.getData().opt("staged"));
        String stagedId = null;
        Object stagedOwner = null;
        File stagedFile = null;
        if (staged) {
            String id = call.getString("id");
            if (id == null || !CALL_ID.matcher(id).matches()) {
                call.reject("invalid-request");
                return;
            }
            File file = stageFile(id);
            // A pending save (picker open or restored), a share copy in flight or another call owns this id: refuse
            // without touching the bytes, so a retry with the same id cannot remove the open picker's source.
            synchronized (this) {
                if (claimedIds.containsKey(id)) {
                    call.reject("unavailable");
                    return;
                }
            }
            if (!file.exists()) {
                call.reject("invalid-request");
                return;
            }
            stagedOwner = new Object();
            if (!claim(id, stagedOwner)) {
                call.reject("unavailable");
                return;
            }
            stagedId = id;
            stagedFile = file;
        }
        String name = call.getString("name");
        if (!isValidName(name)) {
            refuseOwned(call, stagedFile, stagedId, stagedOwner, "invalid-name");
            return;
        }
        String mime = mimeForName(name);
        if (!MIME.matcher(mime).matches()) {
            refuseOwned(call, stagedFile, stagedId, stagedOwner, "invalid-mime");
            return;
        }
        byte[] bytes = null;
        long total;
        if (staged) {
            // The page reports how many bytes it staged; a file of another length is a backup missing chunks.
            Long size = nonNegativeInteger(call.getData().opt("size"));
            if (size == null || stagedFile.length() != size) {
                refuseOwned(call, stagedFile, stagedId, stagedOwner, "invalid-request");
                return;
            }
            total = size;
        } else {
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
            total = bytes.length;
        }
        final SavePending pending;
        synchronized (this) {
            if (destroyed) {
                // A call still running on a destroyed instance can show no picker: it takes no slot and writes nothing,
                // and only the stage body it claimed is removed. A newer save of a recreated activity keeps its files.
                discard(stagedFile);
                release(stagedId, stagedOwner);
                call.reject("unavailable");
                return;
            }
            if (pendingSave != null) {
                if (pendingSave.restored && resumedOnce && !resultWriting) {
                    // A pending restored by load() whose instance has resumed without its result: its picker can no
                    // longer be in front, so the writer's new save supersedes it instead of being locked out.
                    finishPending(pendingSave);
                } else {
                    // A second call while a save is in flight must not delete the staged body that save owns; a
                    // staged body this call owns is removed, since no picker will write it.
                    discard(stagedFile);
                    release(stagedId, stagedOwner);
                    call.reject("unavailable");
                    return;
                }
            }
            pending = new SavePending(name, mime, bytes, new File(pendingDir(), UUID.randomUUID().toString()), stagedId, stagedOwner, System.currentTimeMillis(), total, false);
            pendingSave = pending;
            // From here this pending owns its own generation on disk, so finishing it removes what it wrote and nothing else.
            ACTIVE_PENDING.put(pending.generation, this);
        }
        Activity activity = getActivity();
        if (activityGone(activity)) {
            // The activity is already gone: no picker can be shown, so nothing is written and the slot is free again.
            finishPending(pending);
            call.reject("unavailable");
            return;
        }
        // Persist the private source and its metadata before the picker can take the foreground: the activity can
        // be destroyed while the picker is in front, and the accepted result then needs the bytes in a recreated one.
        if (!persistPending(pending)) {
            finishPending(pending);
            call.reject("unavailable");
            return;
        }
        if (activityGone(activity)) {
            // Destroyed while the bytes were written: no picker can be shown, so this pending's own generation goes.
            finishPending(pending);
            call.reject("unavailable");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        activity.runOnUiThread(() -> {
            try {
                // The activity can also be destroyed while this post waits to run on the main thread.
                if (activityGone(activity)) throw new IllegalStateException("no activity");
                startActivityForResult(call, intent, "saveResult");
                // From here a result can come back, to this instance or to a recreated one, so the generation stays.
                pending.launched = true;
            } catch (Exception e) {
                // No picker on this device, or the activity went away first: nothing was written, the slot is free
                // again and the staged bytes are gone.
                finishPending(pending);
                call.reject("unavailable");
            }
        });
    }

    @ActivityCallback
    private void saveResult(PluginCall call, ActivityResult result) {
        synchronized (this) {
            // A result with no call was restored by a recreated activity and belongs to the pending read back from
            // disk. Results are dispatched before the instance resumes, so a newer save cannot normally be in the
            // slot by now; if one is, the destination was chosen for a file that is gone. Nothing is written for it
            // and the newer save keeps its own picker.
            if (call == null && pendingSave != null && !pendingSave.restored) return;
        }
        if (result != null && result.getResultCode() == Activity.RESULT_CANCELED) {
            SavePending cancelled;
            synchronized (this) {
                cancelled = pendingSave;
            }
            // The writer cancelled the dialog: nothing is written, and only a cancellation answers saved: false.
            finishPending(cancelled);
            if (call != null) {
                JSObject reply = new JSObject();
                reply.put("saved", false);
                call.resolve(reply);
            }
            return;
        }
        Uri uri = null;
        if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            uri = result.getData().getData();
        }
        // From here the result is not a cancellation: the pending still in the slot is claimed for this write, so
        // no new save can supersede it between checking its source and copying it.
        SavePending claimed;
        File writerDir = null;
        File writerBody = null;
        synchronized (this) {
            claimed = pendingSave;
            resultWriting = true;
            File claimedBody = claimed == null ? null : claimed.bodyFile();
            if (result != null && result.getResultCode() == Activity.RESULT_OK && uri != null && claimed != null
                && claimedBody.exists() && claimedBody.length() == claimed.size) {
                // An accepted save's bytes leave the restorable slot before anything is copied: they are moved into a
                // directory this write alone owns, and the pending's own generation is removed in the same lock. A
                // recreated activity can then neither restore, supersede nor prune bytes another instance is copying,
                // and this write can never read the bytes of a save that replaced it. The directory's name is reserved
                // before it exists, so a later instance's prune cannot remove it between the move and the copy.
                String writerId = UUID.randomUUID().toString();
                ACTIVE_WRITERS.add(writerId);
                File dir = new File(writingDir(), writerId);
                File body = new File(dir, "body");
                boolean moved = false;
                try {
                    moved = dir.mkdirs() && claimedBody.renameTo(body) && body.length() == claimed.size;
                } catch (Exception e) {
                    moved = false;
                }
                if (moved) {
                    writerDir = dir;
                    writerBody = body;
                    deleteRecursively(claimed.dir);
                    ACTIVE_PENDING.remove(claimed.generation, this);
                } else {
                    abandonWriter(dir);
                }
            }
        }
        final SavePending work = claimed;
        final File dir = writerDir;
        final File body = writerBody;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || uri == null) {
            // Neither a cancellation nor a destination: nothing can be written, so this is a failure, never a cancel.
            resultWriting = false;
            finishPending(work);
            if (call != null) call.reject("unavailable");
            return;
        }
        // Accepted with a destination. Its bytes are the ones moved out of the slot above and must hold exactly the
        // length the save recorded; a source that was missing, short or could not be moved is a failure, never a
        // cancellation.
        ExecutorService pool = executor;
        if (work == null || body == null || pool == null) {
            // Nothing will copy from the directory the bytes were moved to, so it and its reservation go too.
            abandonWriter(dir);
            resultWriting = false;
            finishPending(work);
            if (call != null) call.reject("unavailable");
            return;
        }
        final Uri target = uri;
        try {
            pool.execute(() -> {
                boolean written = false;
                try {
                    long writtenBytes;
                    try (OutputStream out = getContext().getContentResolver().openOutputStream(target)) {
                        if (out == null) throw new IOException("no output stream");
                        try (InputStream in = new FileInputStream(body)) {
                            writtenBytes = copy(in, out);
                        }
                        out.flush();
                    }
                    if (writtenBytes != work.size) throw new IOException("short write");
                    written = true;
                } catch (Exception e) {
                    written = false;
                } finally {
                    // This write's own directory goes first; the slot and the stage id it held are released after it.
                    deleteRecursively(dir);
                    ACTIVE_WRITERS.remove(dir.getName());
                    finishPending(work);
                    resultWriting = false;
                }
                if (call != null) {
                    if (written) {
                        JSObject reply = new JSObject();
                        reply.put("saved", true);
                        call.resolve(reply);
                    } else {
                        call.reject("unavailable");
                    }
                }
            });
        } catch (Exception e) {
            // The pool refused the copy: the moved bytes and their reservation are removed before the refusal.
            abandonWriter(dir);
            resultWriting = false;
            finishPending(work);
            if (call != null) call.reject("unavailable");
        }
    }

    /** Removes a writer directory and its reservation when no copy will run from it. */
    private static void abandonWriter(File dir) {
        if (dir == null) return;
        deleteRecursively(dir);
        ACTIVE_WRITERS.remove(dir.getName());
    }

    @PluginMethod
    public void share(PluginCall call) {
        boolean staged = Boolean.TRUE.equals(call.getData().opt("staged"));
        String stagedId = null;
        Object stagedOwner = null;
        File stagedFile = null;
        if (staged) {
            String id = call.getString("id");
            if (id == null || !CALL_ID.matcher(id).matches()) {
                call.reject("invalid-request");
                return;
            }
            File file = stageFile(id);
            // A pending save, another share copy or another call owns this id: refuse without touching its bytes.
            synchronized (this) {
                if (claimedIds.containsKey(id)) {
                    call.reject("unavailable");
                    return;
                }
            }
            if (!file.exists()) {
                call.reject("invalid-request");
                return;
            }
            stagedOwner = new Object();
            if (!claim(id, stagedOwner)) {
                call.reject("unavailable");
                return;
            }
            stagedId = id;
            stagedFile = file;
        }
        String name = call.getString("name");
        if (!isValidName(name)) {
            refuseOwned(call, stagedFile, stagedId, stagedOwner, "invalid-name");
            return;
        }
        String mime = mimeForName(name);
        if (!MIME.matcher(mime).matches()) {
            refuseOwned(call, stagedFile, stagedId, stagedOwner, "invalid-mime");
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
        final String shareId = stagedId;
        final Object shareOwner = stagedOwner;
        final long expected = stagedBody != null ? stagedBody.length() : inline.length;
        Runnable task = () -> {
            if (destroyed) {
                // This instance was destroyed while the task waited for its worker: nothing is copied, the staged
                // body is removed and its claim released before the refusal is reported.
                discard(stagedBody);
                release(shareId, shareOwner);
                call.reject("unavailable");
                return;
            }
            // One directory per share, so a second share of the same file name cannot overwrite the copy a live
            // chooser's read grant still points at; the oldest directories are pruned after each share.
            File shareDir = new File(outDir(), UUID.randomUUID().toString());
            File out = new File(shareDir, shareName);
            try {
                if (!shareDir.exists() && !shareDir.mkdirs()) throw new IOException("no cache directory");
                long copied;
                try (OutputStream stream = new FileOutputStream(out)) {
                    if (inline != null) {
                        stream.write(inline);
                        copied = inline.length;
                    } else {
                        try (InputStream in = new FileInputStream(stagedBody)) {
                            copied = copy(in, stream);
                        }
                    }
                    stream.flush();
                }
                if (copied != expected || out.length() != expected) throw new IOException("short share copy");
                // The stage file is no longer the source once the share directory holds every byte: remove it and
                // release the id only after that cleanup.
                discard(stagedBody);
                release(shareId, shareOwner);
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(shareMime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.setClipData(ClipData.newUri(getContext().getContentResolver(), shareName, uri));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, shareName);
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().runOnUiThread(() -> {
                    Activity activity = getActivity();
                    if (activityGone(activity)) {
                        // The chooser cannot be shown from a destroyed activity: the copy is removed and the call
                        // refused, so nothing is left behind.
                        deleteRecursively(shareDir);
                        call.reject("unavailable");
                        return;
                    }
                    JSObject reply = new JSObject();
                    try {
                        activity.startActivity(chooser);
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
                release(shareId, shareOwner);
                call.reject("unavailable");
            }
        };
        ExecutorService pool = executor;
        try {
            if (pool == null) throw new IllegalStateException("executor is shut down");
            pool.execute(task);
        } catch (Exception e) {
            // The pool is gone (this instance's activity was destroyed and shut it down): nothing was copied, so the
            // staged body is removed and its claim released before the refusal is reported.
            refuseOwned(call, stagedFile, stagedId, stagedOwner, "unavailable");
        }
    }

    // ---- claims ---------------------------------------------------------------------------------------------------

    /** Takes ownership of a stage id; false when another call, a share copy or a pending save owns it. */
    private synchronized boolean claim(String id, Object owner) {
        if (id == null) return true;
        if (claimedIds.containsKey(id)) return false;
        claimedIds.put(id, owner);
        return true;
    }

    /** Releases a claim held by the given owner; a different owner is left in place. */
    private synchronized void release(String id, Object owner) {
        if (id == null) return;
        if (claimedIds.get(id) == owner) claimedIds.remove(id);
    }

    private synchronized boolean isClaimed(String id) {
        return id != null && claimedIds.containsKey(id);
    }

    /** Rejects a refused save or share that owned a stage: removes what it staged, then releases its id. */
    private void refuseOwned(PluginCall call, File stagedFile, String id, Object owner, String code) {
        discard(stagedFile);
        release(id, owner);
        call.reject(code);
    }

    // ---- pending save on disk -------------------------------------------------------------------------------------

    /**
     * Writes the pending save's private source file and its metadata into the pending's own directory under
     * cache/file_out/pending, flushed to disk before the picker opens. A staged body is promoted to that source file,
     * so the stage directory can be pruned safely while the picker is in front.
     */
    private boolean persistPending(SavePending pending) {
        synchronized (this) {
            // A destroyed instance, or one whose slot moved on, writes nothing: this pending's own generation is the
            // only directory it may create, and only while it is still this instance's pending save.
            if (destroyed || pendingSave != pending) return false;
        }
        File dir = pending.dir;
        if (!dir.exists() && !dir.mkdirs()) return false;
        File body = pending.bodyFile();
        File meta = new File(dir, "meta");
        File tmpMeta = new File(dir, "meta.tmp");
        try {
            if (pending.bytes != null) {
                try (FileOutputStream out = new FileOutputStream(body)) {
                    out.write(pending.bytes);
                    out.flush();
                    out.getFD().sync();
                }
            } else {
                File stage = stageFile(pending.id);
                boolean moved = stage.exists() && stage.renameTo(body);
                if (!moved && stage.exists()) {
                    try (InputStream in = new FileInputStream(stage); FileOutputStream out = new FileOutputStream(body)) {
                        copy(in, out);
                        out.flush();
                        out.getFD().sync();
                    }
                }
                // The bytes live in this pending's own directory now; the stage file is no longer the source.
                discard(stage);
            }
            // The written or promoted source must hold exactly the bytes the page says it staged.
            if (!body.exists() || body.length() != pending.size) return false;
            JSONObject fields = new JSONObject();
            fields.put("name", pending.name);
            fields.put("mime", pending.mime);
            fields.put("size", pending.size);
            // No "id" key for an inline save: a stored JSON null comes back from Android's opt() as the non-null
            // JSONObject.NULL sentinel, which would make readPending discard an inline pending.
            if (pending.id != null) fields.put("id", pending.id);
            fields.put("created", pending.createdAt);
            byte[] text = fields.toString().getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream out = new FileOutputStream(tmpMeta)) {
                out.write(text);
                out.flush();
                out.getFD().sync();
            }
            if (!tmpMeta.renameTo(meta)) {
                //noinspection ResultOfMethodCallIgnored
                tmpMeta.delete();
                return false;
            }
            synchronized (this) {
                // Destroyed, or no longer this instance's pending, while the bytes were written: the caller removes this
                // pending's own generation, so nothing of it is left for a later instance to restore.
                if (destroyed || pendingSave != pending) return false;
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Reads the newest pending save persisted before a picker opened; null when there is none or its metadata is bad.
     * A generation whose metadata cannot be read is left for the prune, which removes everything it does not keep.
     */
    private SavePending readPending() {
        File[] generations = pendingDir().listFiles();
        if (generations == null) return null;
        SavePending newest = null;
        for (File dir : generations) {
            if (!dir.isDirectory()) continue;
            SavePending candidate = readGeneration(dir);
            if (candidate == null) continue;
            if (newest == null || candidate.createdAt > newest.createdAt) newest = candidate;
        }
        return newest;
    }

    /** Reads one pending generation; null when its metadata is missing, too large or not a pending save's. */
    private SavePending readGeneration(File dir) {
        File meta = new File(dir, "meta");
        if (!meta.isFile() || meta.length() == 0 || meta.length() > PENDING_META_LIMIT) return null;
        try {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            try (InputStream in = new FileInputStream(meta)) {
                byte[] chunk = new byte[4096];
                int read;
                while ((read = in.read(chunk)) > 0) buffer.write(chunk, 0, read);
            }
            JSONObject fields = new JSONObject(new String(buffer.toByteArray(), StandardCharsets.UTF_8));
            String id = null;
            if (fields.has("id") && !fields.isNull("id")) {
                Object idRaw = fields.opt("id");
                if (!(idRaw instanceof String)) return null;
                id = (String) idRaw;
                if (!CALL_ID.matcher(id).matches()) return null;
            }
            String name = fields.getString("name");
            String mime = fields.getString("mime");
            long size = fields.getLong("size");
            long created = fields.getLong("created");
            if (!isValidName(name) || !MIME.matcher(mime).matches() || size < 0 || created <= 0) return null;
            return new SavePending(name, mime, null, dir, id, new Object(), created, size, true);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Removes a pending save from disk and from memory and releases the stage id it owned. Called only after its write
     * finished, or the save was refused, cancelled or superseded, and the id is released last, after the cleanup.
     */
    private void finishPending(SavePending pending) {
        if (pending == null) return;
        synchronized (this) {
            // Each pending owns one generation directory, so this removes only its own bytes: a save that superseded it,
            // or a later instance's save, keeps its files. The directory goes before the slot is freed, so a new save
            // can never write into a directory that is still being removed.
            deleteRecursively(pending.dir);
            ACTIVE_PENDING.remove(pending.generation, this);
            if (pendingSave == pending) pendingSave = null;
            if (pending.id != null) discard(stageFile(pending.id));
            release(pending.id, pending.owner);
        }
    }

    // ---- rules shared with mobile/src/file-out.ts -----------------------------------------------------------------

    /** A JSON integer that is zero or more; null when the value is missing, not an integer or negative. */
    private static Long nonNegativeInteger(Object raw) {
        if (raw instanceof Integer) {
            int value = (Integer) raw;
            return value >= 0 ? (long) value : null;
        }
        if (raw instanceof Long) {
            long value = (Long) raw;
            return value >= 0 ? value : null;
        }
        return null;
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

    /** Copies every byte and answers how many were written, so a short read can be told from a complete copy. */
    private static long copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[65536];
        long total = 0;
        int read;
        while ((read = in.read(buffer)) > 0) {
            out.write(buffer, 0, read);
            total += read;
        }
        return total;
    }

    private File fileOutDir() {
        return new File(getContext().getCacheDir(), "file_out");
    }

    private File stageDir() {
        return new File(fileOutDir(), "stage");
    }

    private File outDir() {
        return new File(fileOutDir(), "out");
    }

    private File pendingDir() {
        return new File(fileOutDir(), "pending");
    }

    /** Where an accepted save's bytes live while they are copied; never served by the app's file provider. */
    private File writingDir() {
        return new File(fileOutDir(), "writing");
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
