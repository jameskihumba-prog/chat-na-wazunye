package com.teachandearn.app;

import android.app.Activity;
import android.net.Uri;
import android.webkit.ValueCallback;
import android.widget.FrameLayout;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceError;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.graphics.Color;

public final class MainActivity extends Activity {
    private static final String HOME = "https://teach-and-earn.teachandearn.workers.dev/";
    private static final String OFFICIAL_HOST = "teach-and-earn.teachandearn.workers.dev";
    private static final String NOTES_PREF = "offline_learning_notes";
    private WebView webView;
    private View offlineView;
    private EditText noteInput;
    private TextView savedNotes;
    private ValueCallback<Uri[]> uploadCallback;
    private static final int FILE_PICKER = 4102;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(6, 69, 47));
        getWindow().setNavigationBarColor(Color.rgb(6, 69, 47));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        buildViews();

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);

        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equalsIgnoreCase(uri.getScheme()) &&
                    OFFICIAL_HOST.equalsIgnoreCase(uri.getHost())) return false;

                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
                if ("https".equals(scheme) || "http".equals(scheme) ||
                    "mailto".equals(scheme) || "tel".equals(scheme)) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException ignored) { }
                }
                return true;
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (uploadCallback != null) uploadCallback.onReceiveValue(null);
                uploadCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("image/*");
                try { startActivityForResult(intent, FILE_PICKER); return true; }
                catch (ActivityNotFoundException error) { uploadCallback = null; return false; }
            }
        });
        if (state == null) webView.loadUrl(HOME);
        else webView.restoreState(state);
    }

    private void buildViews() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));

        LinearLayout offline = new LinearLayout(this);
        offline.setOrientation(LinearLayout.VERTICAL);
        offline.setGravity(android.view.Gravity.CENTER_HORIZONTAL);
        offline.setPadding(24, 24, 24, 24);
        offline.setBackgroundColor(Color.rgb(6, 69, 47));

        TextView title = new TextView(this);
        title.setText("You're offline");
        title.setTextColor(Color.WHITE);
        title.setTextSize(24);
        title.setGravity(android.view.Gravity.CENTER);

        TextView message = new TextView(this);
        message.setText("Your account, marketplace, live classes, chat and payments need an internet connection.");
        message.setTextColor(Color.WHITE);
        message.setTextSize(14);
        message.setGravity(android.view.Gravity.CENTER);
        message.setPadding(0, 8, 0, 14);

        TextView lessonHeading = new TextView(this);
        lessonHeading.setText("OFFLINE STARTER LESSON\nSwahili · Beginner · Lesson 1");
        lessonHeading.setTextColor(Color.rgb(231, 182, 75));
        lessonHeading.setTextSize(19);
        lessonHeading.setGravity(android.view.Gravity.CENTER);
        lessonHeading.setPadding(0, 8, 0, 8);

        TextView lesson = new TextView(this);
        lesson.setText("GREETINGS AND INTRODUCTIONS\n\nHabari? — How are you? / What's the news?\nNzuri, asante. — Fine, thank you.\nJina langu ni … — My name is …\nUnaitwa nani? — What is your name?\nNafurahi kukutana nawe. — Nice to meet you.\n\nPRACTISE\n1. Say “Habari?” and answer “Nzuri, asante.”\n2. Introduce yourself using “Jina langu ni …”\n3. Ask “Unaitwa nani?”\n4. Translate “Nice to meet you” into Swahili.\n5. Read all five phrases aloud twice.\n\nMore personalised downloadable lessons are not yet included.");
        lesson.setTextColor(Color.WHITE);
        lesson.setTextSize(14);
        lesson.setPadding(14, 14, 14, 14);
        lesson.setBackgroundColor(Color.rgb(8, 123, 80));

        noteInput = new EditText(this);
        noteInput.setHint("Write a lesson note or something to remember…");
        noteInput.setTextSize(15);
        noteInput.setMinLines(3);
        noteInput.setGravity(android.view.Gravity.TOP | android.view.Gravity.START);
        noteInput.setPadding(14, 12, 14, 12);
        noteInput.setBackgroundColor(Color.WHITE);
        noteInput.setTextColor(Color.rgb(24, 55, 43));
        noteInput.setHintTextColor(Color.GRAY);

        Button saveNote = new Button(this);
        saveNote.setText("Save note on this device");
        saveNote.setOnClickListener(v -> saveOfflineNote());

        TextView notesHeading = new TextView(this);
        notesHeading.setText("Saved offline notes");
        notesHeading.setTextColor(Color.rgb(231, 182, 75));
        notesHeading.setTextSize(17);
        notesHeading.setPadding(0, 16, 0, 6);

        savedNotes = new TextView(this);
        savedNotes.setTextColor(Color.WHITE);
        savedNotes.setTextSize(13);
        savedNotes.setPadding(0, 4, 0, 14);
        refreshOfflineNotes();

        Button retry = new Button(this);
        retry.setText("Reconnect and try again");
        retry.setOnClickListener(v -> {
            offlineView.setVisibility(View.GONE);
            webView.setVisibility(View.VISIBLE);
            webView.loadUrl(HOME);
        });

        offline.addView(title, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(message, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(lessonHeading, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(lesson, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(noteInput, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(saveNote, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(notesHeading, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(savedNotes, new LinearLayout.LayoutParams(-1, -2));
        offline.addView(retry, new LinearLayout.LayoutParams(-1, -2));

        ScrollView offlineScroll = new ScrollView(this);
        offlineScroll.setFillViewport(true);
        offlineScroll.addView(offline);
        offlineView = offlineScroll;
        root.addView(offlineScroll, new FrameLayout.LayoutParams(-1, -1));
        offlineScroll.setVisibility(View.GONE);
        setContentView(root);
    }

    private void saveOfflineNote() {
        String note = noteInput.getText().toString().trim();
        if (note.isEmpty()) {
            noteInput.setError("Write a note first");
            return;
        }
        SharedPreferences prefs = getSharedPreferences(NOTES_PREF, MODE_PRIVATE);
        String existing = prefs.getString("notes", "");
        String updated = (existing.isEmpty() ? "" : existing + "\n\n──────────\n\n") + note;
        if (updated.length() > 30000) {
            noteInput.setError("Notes are full. Please remove older notes before saving more.");
            return;
        }
        prefs.edit().putString("notes", updated).apply();
        noteInput.setText("");
        refreshOfflineNotes();
    }

    private void refreshOfflineNotes() {
        if (savedNotes == null) return;
        String notes = getSharedPreferences(NOTES_PREF, MODE_PRIVATE).getString("notes", "");
        savedNotes.setText(notes.isEmpty() ? "No notes saved yet." : notes);
    }

    private void showOffline() {
        webView.setVisibility(View.GONE);
        offlineView.setVisibility(View.VISIBLE);
        refreshOfflineNotes();
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_PICKER && uploadCallback != null) {
            Uri[] results = resultCode == RESULT_OK && data != null && data.getData() != null
                ? new Uri[]{data.getData()} : null;
            uploadCallback.onReceiveValue(results);
            uploadCallback = null;
        }
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        if (webView != null) webView.saveState(out);
        super.onSaveInstanceState(out);
    }

    @Override protected void onDestroy() {
        if (uploadCallback != null) { uploadCallback.onReceiveValue(null); uploadCallback = null; }
        if (webView != null) { webView.stopLoading(); webView.destroy(); webView = null; }
        super.onDestroy();
    }
}