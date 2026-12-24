package com.bugsee.capacitor;

import com.bugsee.library.contracts.reporting.Attachment;
import com.bugsee.library.contracts.reporting.Report;

import org.json.JSONArray;
import org.json.JSONObject;

import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;

import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Created reports (A37): the six operations behind the bridge methods {@code createReport}, {@code readReport}, {@code updateReport},
 * {@code addAttachment}, {@code uploadReport} and {@code discardReport}. Native owns the report; JS holds an opaque handle. Every
 * operation validates its input (a malformed argument is {@code invalid}), then looks the handle up ({@code stale} when it is gone:
 * uploaded, discarded, expired, or released by a stop of the SDK, a page reload or the destruction of the plugin) and reports a code-only {@link Outcome}.
 *
 * <p>Operations on the held report run one at a time under {@link #lock}, and a discard of an expired or released report takes the same
 * lock, so a discard never races an attachment being added. Nothing from an exception, a path or a user value is carried out.
 */
final class CreatedReportBridge {
    static final long TTL_MIN_MS = 1000L;
    static final long TTL_MAX_MS = 3_600_000L;
    /** How long the SDK may take to answer {@code createReport}; nothing guarantees that its callback arrives. */
    static final long CREATE_TIMEOUT_MS = 45_000L;
    /** How long the SDK may take to say it took an uploaded report. */
    static final long UPLOAD_TIMEOUT_MS = 45_000L;

    static final int MAX_ATTACHMENTS = 5;
    static final long MAX_ATTACHMENT_BYTES = 3L * 1024L * 1024L;
    static final int ATTACHMENT_NAME_MAX_UNITS = 255;
    private static final int MAX_PATH_UNITS = 4096;

    private final CreatedReports registry;
    private final BridgeOps.SdkPort sdk;
    private final BridgeOps.Scheduler scheduler;
    /** Shared with the registry, which is process-wide: a plugin instance that was re-created must exclude the old one's expiry. */
    private final Object lock;
    /** The file system as the platform gives it; a seam for the JVM tests. */
    volatile FileAccess files = FileAccess.PLATFORM;

    /** The live report-handler deliveries (A52): their handles (rh-N) take the same read, update and attach calls; null where there are none. */
    private final ReportHandlerPipeline handlers;

    CreatedReportBridge(final CreatedReports registry, final BridgeOps.SdkPort sdk, final BridgeOps.Scheduler scheduler) {
        this(registry, sdk, scheduler, null);
    }

    CreatedReportBridge(final CreatedReports registry, final BridgeOps.SdkPort sdk, final BridgeOps.Scheduler scheduler,
            final ReportHandlerPipeline handlers) {
        this.handlers = handlers;
        this.registry = registry;
        this.lock = registry.opLock;
        this.sdk = sdk;
        this.scheduler = scheduler;
    }

    /**
     * Runs {@code work} on the report {@code id} names: a created report under {@link #lock}, or the live report of a handler delivery (A52) under
     * the delivery's own monitor. {@code stale} when the handle names no live report.
     */
    private Outcome withReport(final String id, final ReportHandlerPipeline.Work work) {
        if (ReportHandlerPipeline.isHandle(id)) {
            final Outcome outcome = handlers == null ? null : handlers.apply(id, work);
            return outcome == null ? Outcome.fail(Outcome.Reason.STALE) : outcome;
        }
        synchronized (lock) {
            final Report report = registry.get(id);
            if (report == null) {
                return Outcome.fail(Outcome.Reason.STALE);
            }
            return work.run(report);
        }
    }

    private boolean exists(final String id) {
        return ReportHandlerPipeline.isHandle(id) ? handlers != null && handlers.isLive(id) : registry.get(id) != null;
    }

    private static String handleArg(final Object handle) {
        return handle instanceof String && !((String) handle).isEmpty() ? (String) handle : null;
    }

    // ---- create -------------------------------------------------------------------------------------

    /** @return the stamp of the reservation made (so that the plugin instance asking can release it if it is destroyed first), or 0 when none was made. */
    int create(final Object timeToLiveMs, final BridgeOps.Done done) {
        final Long ttl = timeToLiveMs instanceof Number ? PayloadJson.integral(timeToLiveMs) : null;
        if (ttl == null || ttl < TTL_MIN_MS || ttl > TTL_MAX_MS) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return 0;
        }
        final AtomicBoolean answered = new AtomicBoolean();
        int reserved;
        try {
            reserved = registry.reserve(scheduler, CREATE_TIMEOUT_MS, () -> {
                if (answered.compareAndSet(false, true)) {
                    done.done(Outcome.fail(Outcome.Reason.FAILED)); // the SDK did not answer; its late answer is refused and discarded
                }
            });
        } catch (final Throwable t) {
            Diag.failure("createReport", t.getClass());
            done.done(Outcome.fail(Outcome.Reason.FAILED));
            return 0;
        }
        final int stamp = reserved;
        if (stamp == CreatedReports.BUSY || stamp == CreatedReports.RATE_LIMITED) {
            done.done(Outcome.fail(Outcome.Reason.UNAVAILABLE));
            return 0;
        }
        final AtomicReference<Report> seen = new AtomicReference<>();
        try {
            sdk.createReport(created -> {
                if (created != null && !seen.compareAndSet(null, created) && seen.get() == created) {
                    return; // the SDK answered twice with the same report: the first answer decided what became of it
                }
                String handle = null;
                try {
                    handle = registry.fulfil(stamp, created, ttl, scheduler, this::discardLater);
                } catch (final Throwable t) {
                    Diag.failure("createReport", t.getClass());
                }
                if (handle == null && created != null) {
                    discardLater(created); // refused (timed out, or released): nobody will use it
                }
                if (answered.compareAndSet(false, true)) {
                    done.done(handle == null ? Outcome.fail(Outcome.Reason.FAILED) : Outcome.with("handle", handle));
                } else if (handle != null) {
                    discardLater(registry.take(handle)); // the caller was told it failed: release what was just registered
                }
            });
        } catch (final Throwable t) {
            Diag.failure("createReport", t.getClass());
            registry.fulfil(stamp, null, 0L, scheduler, this::discardLater);
            if (answered.compareAndSet(false, true)) {
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }
        return stamp;
    }

    /** The plugin instance that asked for the reservation {@code stamp} is destroyed: a create still waiting for the SDK is ended (see {@link CreatedReports#releaseReservation}). */
    void releaseReservation(final int stamp) {
        registry.releaseReservation(stamp);
    }

    // ---- read, update, attach -------------------------------------------------------------------------

    Outcome read(final Object handle) {
        final String id = handleArg(handle);
        if (id == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return withReport(id, report -> BridgeOps.guarded("readReport", () -> Outcome.with("json", snapshotJson(report))));
    }

    /** The fields of one {@code updateReport}; a null (or false) field is absent. */
    private static final class Patch {
        boolean hasSummary;
        String summary;
        boolean hasDescription;
        String description;
        Integer severity;
        ArrayList<String> labels;
        Boolean videoIncluded;
        String attributeName;
        Object attributeValue;
        String removeAttribute;
        boolean clearAttributes;
    }

    private static final java.util.Set<String> PATCH_FIELDS = new java.util.HashSet<>(java.util.Arrays.asList(
            "summary", "description", "severity", "labels", "videoIncluded", "attributeName", "attributeJson", "removeAttribute",
            "clearAttributes"));

    /** Every field is checked before any is applied; null is {@code invalid}. */
    private static Patch parsePatch(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            return null;
        }
        final Iterator<String> keys = o.keys();
        while (keys.hasNext()) {
            if (!PATCH_FIELDS.contains(keys.next())) {
                return null;
            }
        }
        final Patch p = new Patch();
        if (o.has("summary")) {
            final Object v = o.opt("summary");
            if (!JSONObject.NULL.equals(v) && !(v instanceof String)) {
                return null;
            }
            p.hasSummary = true;
            p.summary = v instanceof String ? (String) v : null;
        }
        if (o.has("description")) {
            final Object v = o.opt("description");
            if (!JSONObject.NULL.equals(v) && !(v instanceof String)) {
                return null;
            }
            p.hasDescription = true;
            p.description = v instanceof String ? (String) v : null;
        }
        if (o.has("severity")) {
            final Object v = o.opt("severity");
            final Long level = v instanceof Number ? PayloadJson.integral(v) : null;
            if (level == null || level < BridgeOps.SEVERITY_MIN || level > BridgeOps.SEVERITY_MAX) {
                return null;
            }
            p.severity = level.intValue();
        }
        if (o.has("labels")) {
            final Object v = o.opt("labels");
            if (!(v instanceof JSONArray)) {
                return null;
            }
            final ArrayList<String> labels = new ArrayList<>();
            for (int i = 0; i < ((JSONArray) v).length(); i++) {
                final Object item = ((JSONArray) v).opt(i);
                if (!(item instanceof String)) {
                    return null;
                }
                labels.add((String) item);
            }
            p.labels = labels;
        }
        if (o.has("videoIncluded")) {
            final Object v = o.opt("videoIncluded");
            if (!(v instanceof Boolean)) {
                return null;
            }
            p.videoIncluded = (Boolean) v;
        }
        if (o.has("attributeName") != o.has("attributeJson")) {
            return null;
        }
        if (o.has("attributeName")) {
            final Object name = o.opt("attributeName");
            final Object value = name instanceof String && !((String) name).isEmpty() ? ScalarJson.parseScalar(o.opt("attributeJson")) : null;
            if (value == null) {
                return null;
            }
            p.attributeName = (String) name;
            p.attributeValue = value;
        }
        if (o.has("removeAttribute")) {
            final Object v = o.opt("removeAttribute");
            if (!(v instanceof String) || ((String) v).isEmpty()) {
                return null;
            }
            p.removeAttribute = (String) v;
        }
        if (o.has("clearAttributes")) {
            if (!Boolean.TRUE.equals(o.opt("clearAttributes"))) {
                return null;
            }
            p.clearAttributes = true;
        }
        return p;
    }

    Outcome update(final Object handle, final Object json) {
        final String id = handleArg(handle);
        final Patch patch = id == null ? null : parsePatch(json);
        if (patch == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return withReport(id, report -> BridgeOps.guarded("updateReport", () -> {
            if (patch.hasSummary) {
                report.setSummary(patch.summary);
            }
            if (patch.hasDescription) {
                report.setDescription(patch.description);
            }
            if (patch.severity != null) {
                report.setSeverity(com.bugsee.library.contracts.options.IssueSeverity.fromIntValue(patch.severity));
            }
            if (patch.labels != null) {
                report.setLabels(patch.labels);
            }
            if (patch.videoIncluded != null) {
                report.setVideoIncluded(patch.videoIncluded);
            }
            if (patch.clearAttributes) {
                report.clearAllAttributes();
            }
            if (patch.attributeName != null) {
                report.setAttribute(patch.attributeName, (java.io.Serializable) patch.attributeValue);
            }
            if (patch.removeAttribute != null) {
                report.removeAttribute(patch.removeAttribute);
            }
            return Outcome.ok();
        }));
    }

    /** {@code name}: 1 to 255 units, no control character. {@code data} (base64) or {@code path} (absolute): exactly one is a string, the other null. */
    Outcome addAttachment(final Object handle, final Object name, final Object data, final Object path) {
        final String id = handleArg(handle);
        final boolean hasData = data instanceof String;
        final boolean hasPath = path instanceof String;
        if (id == null || !validName(name) || !absentOrText(data) || !absentOrText(path) || hasData == hasPath) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        byte[] bytes = null;
        if (hasData) {
            bytes = decodeBase64((String) data);
            if (bytes == null) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
        } else if (!validPath((String) path)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        if (!exists(id)) {
            return Outcome.fail(Outcome.Reason.STALE);
        }
        // The file is read before the lock is taken, so that an expiry, a discard or an upload waiting for running operations never waits behind file I/O. It is opened without blocking and must be a regular file, so a pipe swapped in for it is refused.
        final byte[] payload;
        if (bytes != null) {
            payload = bytes;
        } else {
            final byte[][] read = new byte[1][];
            final Outcome refused = readFile((String) path, read);
            if (refused != null) {
                return refused;
            }
            payload = read[0];
        }
        return withReport(id, report -> BridgeOps.guarded("addAttachment", () -> {
            final List<Attachment> held = report.getAttachments();
            if (held != null && held.size() >= MAX_ATTACHMENTS) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            return report.addAttachment(payload, (String) name, null) == null ? Outcome.fail(Outcome.Reason.FAILED) : Outcome.ok();
        }));
    }

    private static boolean absentOrText(final Object value) {
        return value == null || JSONObject.NULL.equals(value) || value instanceof String;
    }

    private static boolean validName(final Object name) {
        if (!(name instanceof String)) {
            return false;
        }
        final String s = (String) name;
        if (s.isEmpty() || s.length() > ATTACHMENT_NAME_MAX_UNITS) {
            return false;
        }
        for (int i = 0; i < s.length(); i++) {
            final char c = s.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                return false;
            }
        }
        return true;
    }

    private static boolean validPath(final String path) {
        return path.startsWith("/") && path.length() <= MAX_PATH_UNITS && path.indexOf('\u0000') < 0;
    }

    /**
     * A14: the 3 MB limit holds for the bytes that are attached, not for a size read earlier. The file is read with a bound of
     * 3 MB + 1 byte into memory the report then owns (never the original path), so a file that grows between a check and the read
     * cannot exceed the limit and later changes to the file change nothing. A file that is missing, not a regular file, unreadable or
     * too large is {@code invalid}; an I/O error is {@code failed}. Returns null when {@code out[0]} holds the bytes.
     */
    private Outcome readFile(final String path, final byte[][] out) {
        final FileAccess fs = files;
        FileDescriptor descriptor = null;
        try {
            // Opened without blocking and checked on the descriptor, so a path swapped for a pipe after a look cannot stall the plugin thread.
            descriptor = fs.open(path);
            if (!fs.isRegular(descriptor)) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            final java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            final byte[] buffer = new byte[8192];
            long copied = 0;
            try (InputStream in = fs.stream(descriptor)) {
                while (copied <= MAX_ATTACHMENT_BYTES) {
                    final int want = (int) Math.min(buffer.length, MAX_ATTACHMENT_BYTES + 1 - copied);
                    final int got = in.read(buffer, 0, want);
                    if (got < 0) {
                        break;
                    }
                    bytes.write(buffer, 0, got);
                    copied += got;
                }
            }
            if (copied > MAX_ATTACHMENT_BYTES) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            out[0] = bytes.toByteArray();
            return null;
        } catch (final FileAccess.OpenError e) {
            Diag.failure("addAttachment", e.getClass());
            return Outcome.fail(reasonForErrno(e.errno));
        } catch (final IOException e) {
            Diag.failure("addAttachment", e.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        } catch (final Throwable t) {
            Diag.failure("addAttachment", t.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        } finally {
            if (descriptor != null) {
                fs.close(descriptor); // a stream over a descriptor does not own it
            }
        }
    }

    /** The same split on both platforms: a path that does not name a readable file is the caller's mistake; anything else is a failure. */
    static Outcome.Reason reasonForErrno(final int errno) {
        switch (errno) {
            case 1:  // EPERM
            case 2:  // ENOENT
            case 6:  // ENXIO
            case 13: // EACCES
            case 20: // ENOTDIR
            case 21: // EISDIR
            case 36: // ENAMETOOLONG
            case 40: // ELOOP (Android is Linux: these numbers are fixed)
                return Outcome.Reason.INVALID;
            default:
                return Outcome.Reason.FAILED;
        }
    }

    /** What the bounded file read needs of the platform. */
    interface FileAccess {
        /** A failed open, with the errno the platform gave. */
        final class OpenError extends Exception {
            final int errno;

            OpenError(final int errno) {
                super();
                this.errno = errno;
            }

            // No stack trace is wanted. The four-argument Exception constructor that says so is API 24; the plugin's minimum is 22.
            @Override
            public synchronized Throwable fillInStackTrace() {
                return this;
            }
        }

        FileDescriptor open(String path) throws OpenError;

        boolean isRegular(FileDescriptor descriptor) throws OpenError;

        InputStream stream(FileDescriptor descriptor);

        void close(FileDescriptor descriptor);

        FileAccess PLATFORM = new FileAccess() {
            @Override
            public FileDescriptor open(final String path) throws OpenError {
                try {
                    return Os.open(path, OsConstants.O_RDONLY | OsConstants.O_NONBLOCK, 0);
                } catch (final ErrnoException e) {
                    throw new OpenError(e.errno);
                }
            }

            @Override
            public boolean isRegular(final FileDescriptor descriptor) throws OpenError {
                try {
                    return OsConstants.S_ISREG(Os.fstat(descriptor).st_mode);
                } catch (final ErrnoException e) {
                    throw new OpenError(e.errno);
                }
            }

            @Override
            public InputStream stream(final FileDescriptor descriptor) {
                return new FileInputStream(descriptor); // does not own the descriptor: closed by the caller
            }

            @Override
            public void close(final FileDescriptor descriptor) {
                try {
                    Os.close(descriptor);
                } catch (final ErrnoException e) {
                    Diag.failure("addAttachment", e.getClass());
                }
            }
        };
    }

    /** Strict base64 (standard alphabet, padded to a multiple of four); null for anything else or more than 3 MB decoded. */
    static byte[] decodeBase64(final String text) {
        final int length = text.length();
        if (length % 4 != 0) {
            return null;
        }
        int pad = 0;
        if (length > 0 && text.charAt(length - 1) == '=') {
            pad = length > 1 && text.charAt(length - 2) == '=' ? 2 : 1;
        }
        final long size = (long) (length / 4) * 3 - pad;
        if (size > MAX_ATTACHMENT_BYTES) {
            return null;
        }
        final byte[] out = new byte[(int) size];
        int o = 0;
        for (int i = 0; i < length; i += 4) {
            final boolean last = i + 4 == length;
            int block = 0;
            for (int j = 0; j < 4; j++) {
                final char c = text.charAt(i + j);
                final int v;
                if (c >= 'A' && c <= 'Z') {
                    v = c - 'A';
                } else if (c >= 'a' && c <= 'z') {
                    v = c - 'a' + 26;
                } else if (c >= '0' && c <= '9') {
                    v = c - '0' + 52;
                } else if (c == '+') {
                    v = 62;
                } else if (c == '/') {
                    v = 63;
                } else if (c == '=' && last && j >= 4 - pad) {
                    v = 0;
                } else {
                    return null;
                }
                block = (block << 6) | v;
            }
            final int bytes = last ? 3 - pad : 3;
            for (int k = 0; k < bytes; k++) {
                out[o++] = (byte) (block >> (16 - 8 * k));
            }
        }
        return out;
    }

    // ---- upload, discard, release -----------------------------------------------------------------------

    /** The report is taken at once (a later call finds nothing), after the operations already running on it; then the SDK is asked. */
    void upload(final Object handle, final BridgeOps.Done done) {
        final String id = handleArg(handle);
        if (id == null) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        final Report report = registry.take(id);
        if (report == null) {
            done.done(Outcome.fail(Outcome.Reason.STALE));
            return;
        }
        final AtomicBoolean answered = new AtomicBoolean();
        final AtomicBoolean accepted = new AtomicBoolean();
        final AtomicReference<Runnable> cancel = new AtomicReference<>();
        // A deadline on the SDK's answer: nothing says its callback must come. The report may still be sent after this.
        try {
            cancel.set(scheduler.schedule(() -> {
                if (answered.compareAndSet(false, true)) {
                    done.done(Outcome.fail(Outcome.Reason.FAILED));
                }
            }, UPLOAD_TIMEOUT_MS));
        } catch (final Throwable t) {
            Diag.failure("uploadReport", t.getClass());
            discardLater(report); // no deadline can be kept, so the report is not handed over
            done.done(Outcome.fail(Outcome.Reason.FAILED));
            return;
        }
        awaitRunningOperations();
        try {
            sdk.uploadReport(report, ok -> {
                if (Boolean.TRUE.equals(ok)) {
                    accepted.set(true);
                } else if (!accepted.get()) {
                    discardLater(report); // declined (even after the deadline answered): the report will not be sent
                }
                if (answered.compareAndSet(false, true)) {
                    final Runnable stop = cancel.getAndSet(null);
                    if (stop != null) {
                        stop.run();
                    }
                    done.done(Boolean.TRUE.equals(ok) ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED));
                }
            });
        } catch (final Throwable t) {
            Diag.failure("uploadReport", t.getClass());
            if (!accepted.get()) {
                discardLater(report); // the SDK refused to take it (also after the deadline answered)
            }
            if (answered.compareAndSet(false, true)) {
                final Runnable stop = cancel.getAndSet(null);
                if (stop != null) {
                    stop.run();
                }
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }
    }

    /** Returns once an operation that was running on the report when it was taken has finished (the lock is the operations' mutual exclusion). */
    private void awaitRunningOperations() {
        synchronized (lock) {
            return;
        }
    }

    Outcome discard(final Object handle) {
        final String id = handleArg(handle);
        if (id == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Report report = registry.take(id);
        if (report == null) {
            return Outcome.fail(Outcome.Reason.STALE);
        }
        discardLater(report);
        return Outcome.ok();
    }

    /** A stop of the SDK or a page reload (the plugin's own destruction drops only its own handle): whatever is reserved or held is gone, and its attachments are cleared. */
    void release() {
        discardLater(registry.release());
    }

    /** A stop begins; see {@link CreatedReports#beginStop()}. */
    int beginStop() {
        final int stop = registry.beginStop();
        release();
        return stop;
    }

    /** A stop answered (also late): drops what the run it ended still holds. */
    void releaseAfterStop(final int stop) {
        discardLater(registry.release(stop));
    }

    /**
     * Clears the attachments of a report that will not be sent, off the caller's thread (it may be the UI thread). Clearing waits for the
     * operation lock and may be slow, so it never runs on the deadline thread.
     */
    private static final java.util.concurrent.Executor DISCARDER = java.util.concurrent.Executors.newSingleThreadExecutor(runnable -> {
        final Thread thread = new Thread(runnable, "bugsee-report-discard");
        thread.setDaemon(true);
        return thread;
    });

    /** A seam for the JVM tests. */
    volatile java.util.concurrent.Executor discarder = DISCARDER;

    private void discardLater(final Report report) {
        if (report != null) {
            try {
                discarder.execute(() -> discardNow(report));
            } catch (final Throwable t) {
                // No thread to clear on: the report is out of the registry already, so its attachments only stay in memory until it is collected.
                Diag.failure("discardReport", t.getClass());
            }
        }
    }

    private void discardNow(final Report report) {
        synchronized (lock) {
            try {
                report.clearAttachments();
            } catch (final Throwable t) {
                Diag.failure("discardReport", t.getClass());
            }
        }
    }

    // ---- snapshot ---------------------------------------------------------------------------------------

    private static String textOrNull(final String value) {
        return value == null ? "null" : ScalarJson.toText(value);
    }

    /** The JSON text of the report's fields (A37). {@code severity} is the SDK's integer, or null. */
    static String snapshotJson(final Report report) {
        final StringBuilder sb = new StringBuilder("{\"summary\":").append(textOrNull(report.getSummary()));
        sb.append(",\"description\":").append(textOrNull(report.getDescription()));
        final com.bugsee.library.contracts.options.IssueSeverity severity = report.getSeverity();
        sb.append(",\"severity\":").append(severity == null ? "null" : Integer.toString(severity.getValue()));
        sb.append(",\"labels\":[");
        final List<String> labels = report.getLabels();
        boolean first = true;
        if (labels != null) {
            for (final String label : labels) {
                if (label != null) {
                    sb.append(first ? "" : ",").append(ScalarJson.toText(label));
                    first = false;
                }
            }
        }
        final Map<String, ? extends java.io.Serializable> attributes = report.getAttributes();
        sb.append("],\"attributes\":").append(ScalarJson.toObjectText(attributes));
        sb.append(",\"attachmentNames\":[");
        first = true;
        final List<Attachment> attachments = report.getAttachments();
        if (attachments != null) {
            for (final Attachment attachment : attachments) {
                final String name = attachment == null ? null : attachment.getName();
                if (name != null) {
                    sb.append(first ? "" : ",").append(ScalarJson.toText(name));
                    first = false;
                }
            }
        }
        return sb.append("],\"videoIncluded\":").append(report.isVideoIncluded()).append('}').toString();
    }
}
