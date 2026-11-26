package com.ntk.reordersuite;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "NtkNativeFiles",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        )
    }
)
public class NtkNativeFilesPlugin extends Plugin {

    private static String sanitizeFilename(String rawName) {
        if (rawName == null || rawName.trim().isEmpty()) {
            return "ntk-export.bin";
        }
        String base = new File(rawName).getName();
        String cleaned = base.replaceAll("[^a-zA-Z0-9._-]+", "_");
        return cleaned.isEmpty() ? "ntk-export.bin" : cleaned;
    }

    private static String sanitizeDraftId(String rawId) {
        if (rawId == null || rawId.trim().isEmpty()) {
            return "draft_" + System.currentTimeMillis();
        }
        String cleaned = rawId.replaceAll("[^a-zA-Z0-9_-]+", "_");
        if (cleaned.length() > 64) {
            cleaned = cleaned.substring(0, 64);
        }
        return cleaned.isEmpty() ? "draft_" + System.currentTimeMillis() : cleaned;
    }

    private static String mimeToExt(String mimeType) {
        String lower = mimeType == null ? "" : mimeType.toLowerCase(Locale.US);
        if (lower.contains("wav")) return "wav";
        if (lower.contains("mp4") || lower.contains("m4a")) return "m4a";
        if (lower.contains("mpeg") || lower.contains("mp3")) return "mp3";
        if (lower.contains("ogg")) return "ogg";
        return "webm";
    }

    private File getLiveAutoSaveDir() {
        File base = getContext().getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS);
        if (base == null) {
            base = getContext().getFilesDir();
        }
        File liveDir = new File(new File(base, "NTK Reorder Suite"), "Live-AutoSave");
        if (!liveDir.exists()) {
            liveDir.mkdirs();
        }
        return liveDir;
    }

    private static void writeJsonAtomic(File target, JSONObject obj) throws Exception {
        File tmp = new File(target.getParentFile(), target.getName() + ".tmp");
        byte[] bytes = obj.toString(2).getBytes(StandardCharsets.UTF_8);
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(bytes);
            fos.flush();
            fos.getFD().sync();
        }
        if (target.exists()) {
            target.delete();
        }
        if (!tmp.renameTo(target)) {
            try (FileOutputStream fos = new FileOutputStream(target)) {
                fos.write(bytes);
                fos.flush();
                fos.getFD().sync();
            }
            tmp.delete();
        }
    }

    private static byte[] readAllBytes(File f) throws Exception {
        try (FileInputStream fis = new FileInputStream(f); ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = fis.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
            return bos.toByteArray();
        }
    }

    private String saveBytesToRecordings(String filename, String mimeType, byte[] bytes) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(
                MediaStore.Downloads.RELATIVE_PATH,
                Environment.DIRECTORY_DOWNLOADS + "/NTK Reorder Suite/Recordings"
            );
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IllegalStateException("Unable to create file in Downloads.");
            }
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) {
                    throw new IllegalStateException("Unable to open Downloads output stream.");
                }
                out.write(bytes);
                out.flush();
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return "Downloads/NTK Reorder Suite/Recordings/" + filename;
        }

        File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) {
            dir = new File(getContext().getFilesDir(), "exports");
        }
        File appDir = new File(new File(dir, "NTK Reorder Suite"), "Recordings");
        if (!appDir.exists()) {
            appDir.mkdirs();
        }
        File target = new File(appDir, filename);
        try (FileOutputStream fos = new FileOutputStream(target)) {
            fos.write(bytes);
            fos.flush();
            fos.getFD().sync();
        }
        return target.getAbsolutePath();
    }

    @PluginMethod
    public void getAutoSaveInfo(PluginCall call) {
        File liveDir = getLiveAutoSaveDir();
        String recordingsDir;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            recordingsDir = "Downloads/NTK Reorder Suite/Recordings";
        } else {
            File dl = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            File rec = new File(new File(dl != null ? dl : getContext().getFilesDir(), "NTK Reorder Suite"), "Recordings");
            recordingsDir = rec.getAbsolutePath();
        }
        JSObject ret = new JSObject();
        ret.put("recordingsDir", recordingsDir);
        ret.put("liveDir", liveDir.getAbsolutePath());
        ret.put("platform", "android");
        ret.put("canChangeFolder", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestMicrophonePermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("microphone", call, "microphonePermCallback");
    }

    @PermissionCallback
    private void microphonePermCallback(PluginCall call) {
        boolean granted = getPermissionState("microphone") == PermissionState.GRANTED;
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void startLiveDraft(PluginCall call) {
        try {
            String draftId = sanitizeDraftId(call.getString("draftId"));
            String mimeType = call.getString("mimeType", "audio/webm");
            String ext = mimeToExt(mimeType);
            File liveDir = getLiveAutoSaveDir();
            String audioFileName = "LIVE_" + draftId + "." + ext;
            File audioFile = new File(liveDir, audioFileName);
            File metaFile = new File(liveDir, "LIVE_" + draftId + ".meta.json");

            if (!audioFile.exists()) {
                audioFile.createNewFile();
            }

            JSONObject meta = new JSONObject();
            meta.put("draftId", draftId);
            meta.put("title", call.getString("title", "Live Recording"));
            meta.put("workerTag", call.getString("workerTag", ""));
            meta.put("folder", call.getString("folder", "General"));
            meta.put("mimeType", mimeType);
            meta.put("startedAt", call.getLong("startedAt", System.currentTimeMillis()));
            meta.put("updatedAt", System.currentTimeMillis());
            meta.put("durationSec", 0);
            meta.put("sizeBytes", audioFile.length());
            meta.put("audioFileName", audioFileName);
            String bookmarksJson = call.getString("bookmarksJson", "[]");
            meta.put("bookmarks", new JSONArray(bookmarksJson));

            writeJsonAtomic(metaFile, meta);

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("draftId", draftId);
            ret.put("audioPath", audioFile.getAbsolutePath());
            ret.put("liveDir", liveDir.getAbsolutePath());
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("startLiveDraft failed: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void appendLiveChunk(PluginCall call) {
        try {
            String draftId = sanitizeDraftId(call.getString("draftId"));
            String base64Chunk = call.getString("base64Chunk", "");
            File liveDir = getLiveAutoSaveDir();
            File metaFile = new File(liveDir, "LIVE_" + draftId + ".meta.json");
            JSONObject meta = metaFile.exists()
                ? new JSONObject(new String(readAllBytes(metaFile), StandardCharsets.UTF_8))
                : new JSONObject();
            String audioFileName = meta.optString("audioFileName", "LIVE_" + draftId + ".webm");
            File audioFile = new File(liveDir, sanitizeFilename(audioFileName));

            if (base64Chunk != null && !base64Chunk.isEmpty()) {
                byte[] chunkBytes = Base64.decode(base64Chunk, Base64.DEFAULT);
                try (FileOutputStream fos = new FileOutputStream(audioFile, true)) {
                    fos.write(chunkBytes);
                    fos.flush();
                    fos.getFD().sync();
                }
            }

            if (call.hasOption("title")) meta.put("title", call.getString("title"));
            if (call.hasOption("workerTag")) meta.put("workerTag", call.getString("workerTag"));
            if (call.hasOption("folder")) meta.put("folder", call.getString("folder"));
            if (call.hasOption("durationSec")) meta.put("durationSec", call.getDouble("durationSec", 0.0));
            if (call.hasOption("bookmarksJson")) {
                meta.put("bookmarks", new JSONArray(call.getString("bookmarksJson", "[]")));
            }
            meta.put("sizeBytes", audioFile.length());
            long now = System.currentTimeMillis();
            meta.put("updatedAt", now);
            writeJsonAtomic(metaFile, meta);

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("sizeBytes", audioFile.length());
            ret.put("savedAt", now);
            ret.put("audioPath", audioFile.getAbsolutePath());
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("appendLiveChunk failed: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void updateLiveMeta(PluginCall call) {
        try {
            String draftId = sanitizeDraftId(call.getString("draftId"));
            File liveDir = getLiveAutoSaveDir();
            File metaFile = new File(liveDir, "LIVE_" + draftId + ".meta.json");
            if (!metaFile.exists()) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                call.resolve(ret);
                return;
            }
            JSONObject meta = new JSONObject(new String(readAllBytes(metaFile), StandardCharsets.UTF_8));
            if (call.hasOption("title")) meta.put("title", call.getString("title"));
            if (call.hasOption("workerTag")) meta.put("workerTag", call.getString("workerTag"));
            if (call.hasOption("folder")) meta.put("folder", call.getString("folder"));
            if (call.hasOption("durationSec")) meta.put("durationSec", call.getDouble("durationSec", 0.0));
            if (call.hasOption("bookmarksJson")) {
                meta.put("bookmarks", new JSONArray(call.getString("bookmarksJson", "[]")));
            }
            long now = System.currentTimeMillis();
            meta.put("updatedAt", now);
            writeJsonAtomic(metaFile, meta);

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("updatedAt", now);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("updateLiveMeta failed: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void finalizeLiveDraft(PluginCall call) {
        try {
            String draftId = sanitizeDraftId(call.getString("draftId"));
            String mimeType = call.getString("mimeType", "audio/webm");
            String ext = mimeToExt(mimeType);
            String title = call.getString("title", "Recording");
            String stamp = new SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US).format(new Date());
            String finalName = sanitizeFilename(stamp + "_" + title + "." + ext);

            File liveDir = getLiveAutoSaveDir();
            File metaFile = new File(liveDir, "LIVE_" + draftId + ".meta.json");
            File audioFile = null;
            if (metaFile.exists()) {
                JSONObject meta = new JSONObject(new String(readAllBytes(metaFile), StandardCharsets.UTF_8));
                audioFile = new File(liveDir, sanitizeFilename(meta.optString("audioFileName", "")));
            }
            if (audioFile == null || !audioFile.exists()) {
                audioFile = new File(liveDir, "LIVE_" + draftId + "." + ext);
            }

            byte[] bytes;
            String base64Final = call.getString("base64Final");
            if (base64Final != null && !base64Final.isEmpty()) {
                bytes = Base64.decode(base64Final, Base64.DEFAULT);
            } else if (audioFile.exists()) {
                bytes = readAllBytes(audioFile);
            } else {
                call.reject("No audio data to finalize.");
                return;
            }

            String savedFilePath = saveBytesToRecordings(finalName, mimeType, bytes);
            if (audioFile.exists()) audioFile.delete();
            if (metaFile.exists()) metaFile.delete();

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("savedFilePath", savedFilePath);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("finalizeLiveDraft failed: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void listLiveDrafts(PluginCall call) {
        try {
            File liveDir = getLiveAutoSaveDir();
            File[] files = liveDir.listFiles();
            JSArray list = new JSArray();
            if (files != null) {
                for (File f : files) {
                    if (!f.getName().startsWith("LIVE_") || !f.getName().endsWith(".meta.json")) {
                        continue;
                    }
                    try {
                        JSONObject meta = new JSONObject(new String(readAllBytes(f), StandardCharsets.UTF_8));
                        File audioFile = new File(liveDir, sanitizeFilename(meta.optString("audioFileName", "")));
                        if (audioFile.exists() && audioFile.length() > 0) {
                            meta.put("sizeBytes", audioFile.length());
                            meta.put("audioPath", audioFile.getAbsolutePath());
                            list.put(meta);
                        }
                    } catch (Exception ignored) {
                        // Skip corrupted meta
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("drafts", list);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("listLiveDrafts failed: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void readLiveDraft(PluginCall call) {
        try {
            String draftId = sanitizeDraftId(call.getString("draftId"));
            File liveDir = getLiveAutoSaveDir();
            File metaFile = new File(liveDir, "LIVE_" + draftId + ".meta.json");
            if (!metaFile.exists()) {
                call.reject("Draft metadata not found.");
                return;
            }
            JSONObject meta = new JSONObject(new String(readAllBytes(metaFile), StandardCharsets.UTF_8));
            File audioFile = new File(liveDir, sanitizeFilename(meta.optString("audioFileName", "")));
            if (!audioFile.exists()) {
                call.reject("Draft audio file not found.");
                return;
            }
            byte[] bytes = readAllBytes(audioFile);
            String base64 = Base64.encodeToString(bytes, Base64.NO_WRAP);

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("base64Data", base64);
            ret.put("metaJson", meta.toString());
            ret.put("audioPath", audioFile.getAbsolutePath());
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("readLiveDraft failed: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void discardLiveDraft(PluginCall call) {
        try {
            String draftId = sanitizeDraftId(call.getString("draftId"));
            File liveDir = getLiveAutoSaveDir();
            File[] files = liveDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.getName().startsWith("LIVE_" + draftId + ".")) {
                        f.delete();
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("discardLiveDraft failed: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void saveExportFile(PluginCall call) {
        String filename = sanitizeFilename(call.getString("filename"));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String base64Data = call.getString("base64Data");
        if (base64Data == null || base64Data.isEmpty()) {
            call.reject("Missing file data.");
            return;
        }

        try {
            byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
            String savedPath = saveBytesToRecordings(filename, mimeType, bytes);
            JSObject ret = new JSObject();
            ret.put("filename", filename);
            ret.put("savedPath", savedPath);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Failed to save file: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void shareExportFile(PluginCall call) {
        String filename = sanitizeFilename(call.getString("filename"));
        String mimeType = call.getString("mimeType", "audio/webm");
        String base64Data = call.getString("base64Data");
        String title = call.getString("title", "NTK Reorder Suite");
        String text = call.getString("text", "Shared from NTK Reorder Suite");

        if (base64Data == null || base64Data.isEmpty()) {
            call.reject("Missing file data.");
            return;
        }

        try {
            byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
            File exportsDir = new File(getContext().getCacheDir(), "exports");
            if (!exportsDir.exists()) {
                exportsDir.mkdirs();
            }
            File shareFile = new File(exportsDir, filename);
            try (FileOutputStream fos = new FileOutputStream(shareFile)) {
                fos.write(bytes);
            }

            Uri contentUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                shareFile
            );

            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(mimeType);
            shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
            shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);
            shareIntent.putExtra(Intent.EXTRA_TEXT, text);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(shareIntent, "Share " + title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(chooser);

            JSObject ret = new JSObject();
            ret.put("shared", true);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Share failed: " + ex.getMessage(), ex);
        }
    }
}
