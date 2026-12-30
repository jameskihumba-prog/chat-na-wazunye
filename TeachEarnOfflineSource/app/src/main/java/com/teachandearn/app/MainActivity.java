package com.teachandearn.app;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.*;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import android.util.Base64;

public class MainActivity extends Activity {
    private static final String HOME = "https://teach-and-earn.teachandearn.workers.dev/";
    private static final String PREF = "offline_game_secure_v1";
    private static final String ALIAS = "teach_earn_game_score_aes_v1";
    private WebView web;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        if (android.os.Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (url == null || !url.startsWith("file:///android_asset/")) view.removeJavascriptInterface("GameScores");
                super.onPageStarted(view, url, favicon);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return !isTrusted(req.getUrl().toString());
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && !req.getUrl().toString().startsWith("file:///android_asset/")) loadOffline();
            }
        });
        if (online()) { web.removeJavascriptInterface("GameScores"); web.loadUrl(HOME); } else loadOffline();
    }

    private boolean isTrusted(String u) {
        try {
            android.net.Uri x = android.net.Uri.parse(u);
            return "https".equalsIgnoreCase(x.getScheme()) && "teach-and-earn.teachandearn.workers.dev".equalsIgnoreCase(x.getHost());
        } catch (Exception e) { return false; }
    }
    private boolean online() {
        try {
            ConnectivityManager cm = (ConnectivityManager)getSystemService(Context.CONNECTIVITY_SERVICE);
            Network n = cm.getActiveNetwork();
            NetworkCapabilities c = cm.getNetworkCapabilities(n);
            return c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) { return false; }
    }
    private void loadOffline() {
        web.addJavascriptInterface(new ScoreBridge(), "GameScores");
        web.loadUrl("file:///android_asset/offline.html");
    }
    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null);
        if (ks.containsAlias(ALIAS)) return (SecretKey)ks.getKey(ALIAS, null);
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).setRandomizedEncryptionRequired(true).build());
        return kg.generateKey();
    }
    private String encrypt(String value) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = c.getIV(), body = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(body, Base64.NO_WRAP);
    }
    private String decrypt(String packed) throws Exception {
        String[] p = packed.split(":", 2); if (p.length != 2) return "0";
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(p[0], Base64.NO_WRAP)));
        return new String(c.doFinal(Base64.decode(p[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }
    public class ScoreBridge {
        @JavascriptInterface public String loadScore() {
            try { String v = getSharedPreferences(PREF, MODE_PRIVATE).getString("score", null); return v == null ? "0" : decrypt(v); }
            catch (Exception e) { return "0"; }
        }
        @JavascriptInterface public boolean saveScore(int score) {
            if (score < 0 || score > 1000000) return false;
            try { return getSharedPreferences(PREF, MODE_PRIVATE).edit().putString("score", encrypt(Integer.toString(score))).commit(); }
            catch (Exception e) { return false; }
        }
    }
    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
    @Override protected void onDestroy() {
        if (web != null) { web.removeJavascriptInterface("GameScores"); web.destroy(); }
        super.onDestroy();
    }
}
