package app.gradewise.hybrid;

import android.content.ActivityNotFoundException;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends ComponentActivity {
    private static final String APP_HOST = WebViewAssetLoader.DEFAULT_DOMAIN;
    private static final String APP_ORIGIN = "https://" + APP_HOST;
    private static final String APP_PATH = "/app/";
    private static final String ENTRY_PATH = APP_PATH + "index.html";
    private static final String PDF_TYPE = "application/pdf";
    private static final int MAX_PDF_BYTES = 64 * 1024 * 1024;
    private static final int MAX_BASE64_LENGTH = ((MAX_PDF_BYTES + 2) / 3) * 4;
    private static final String CONTENT_POLICY = "default-src 'self'; "
        + "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; "
        + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; "
        + "base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'";

    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private final ActivityResultLauncher<String> savePdf = registerForActivityResult(
        new ActivityResultContracts.CreateDocument(PDF_TYPE), this::completeSave
    );
    private WebView webView;
    private JavaScriptReplyProxy pendingReply;
    private byte[] pendingPdf;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);

        FrameLayout content = new FrameLayout(this);
        content.setBackgroundColor(Color.WHITE);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        webView = new WebView(this);
        content.addView(webView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
        ));
        setContentView(content);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), content);
        bars.setAppearanceLightStatusBars(true);
        bars.setAppearanceLightNavigationBars(true);

        WebView.setWebContentsDebuggingEnabled(
            (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0
        );
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        webView.setNetworkAvailable(false);

        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
            .addPathHandler(APP_PATH, this::bundledAsset)
            .build();
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                return !sameOrigin(url) || !ENTRY_PATH.equals(url.getPath());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("blob".equals(url.getScheme()) || "data".equals(url.getScheme())) return null;
                if (!sameOrigin(url) || !"GET".equals(request.getMethod())) return unavailable();
                WebResourceResponse response = assets.shouldInterceptRequest(url);
                return response == null ? unavailable() : response;
            }
        });

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                webView, "GradeWiseAndroid", Collections.singleton(APP_ORIGIN),
                (view, message, origin, mainFrame, reply) -> {
                    if (mainFrame && sameOrigin(origin)) requestSave(message, reply);
                }
            );
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack();
                else finish();
            }
        });
        webView.loadUrl(APP_ORIGIN + ENTRY_PATH);
    }

    private WebResourceResponse bundledAsset(String path) {
        if (!path.equals("index.html") && !path.matches("assets/[a-zA-Z0-9_.-]+")) return unavailable();
        String type;
        if (path.endsWith(".html")) type = "text/html";
        else if (path.endsWith(".js") || path.endsWith(".mjs")) type = "text/javascript";
        else if (path.endsWith(".css")) type = "text/css";
        else if (path.endsWith(".wasm")) type = "application/wasm";
        else if (path.endsWith(".woff2")) type = "font/woff2";
        else type = "application/octet-stream";
        try {
            WebResourceResponse response = new WebResourceResponse(
                type, type.startsWith("text/") ? "UTF-8" : null, getAssets().open("web/" + path)
            );
            if (path.equals("index.html")) {
                response.setResponseHeaders(Collections.singletonMap("Content-Security-Policy", CONTENT_POLICY));
            }
            return response;
        } catch (IOException error) {
            return unavailable();
        }
    }

    private static boolean sameOrigin(Uri uri) {
        return "https".equals(uri.getScheme()) && APP_HOST.equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443) && uri.getUserInfo() == null;
    }

    private static WebResourceResponse unavailable() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(),
            new ByteArrayInputStream(new byte[0]));
    }

    private void requestSave(WebMessageCompat message, JavaScriptReplyProxy reply) {
        if (pendingReply != null) {
            send(reply, "error", "Finish the current PDF save first.");
            return;
        }
        if (message.getType() != WebMessageCompat.TYPE_STRING) {
            send(reply, "error", "The PDF could not be opened for saving.");
            return;
        }
        String data = message.getData();
        if (data == null || data.length() > MAX_BASE64_LENGTH + 1024) {
            send(reply, "error", "Choose a PDF of 64 MiB or less.");
            return;
        }
        pendingReply = reply;
        files.execute(() -> {
            try {
                JSONObject request = new JSONObject(data);
                String name = pdfName(request.getString("filename"));
                String base64 = request.getString("base64");
                if (base64.length() > MAX_BASE64_LENGTH) throw new IllegalArgumentException();
                byte[] pdf = Base64.decode(base64, Base64.DEFAULT);
                if (pdf.length < 5 || pdf.length > MAX_PDF_BYTES || pdf[0] != '%' || pdf[1] != 'P'
                    || pdf[2] != 'D' || pdf[3] != 'F' || pdf[4] != '-') throw new IllegalArgumentException();
                runOnUiThread(() -> openSavePicker(pdf, name, reply));
            } catch (JSONException | IllegalArgumentException error) {
                runOnUiThread(() -> finishSave(reply, "error", "The PDF could not be opened for saving."));
            }
        });
    }

    private static String pdfName(String filename) {
        String name = filename.replaceAll("[^a-zA-Z0-9._ -]", "_").trim();
        if (name.toLowerCase(Locale.ROOT).endsWith(".pdf")) name = name.substring(0, name.length() - 4);
        if (name.isEmpty()) name = "gradewise";
        return name.substring(0, Math.min(116, name.length())) + ".pdf";
    }

    private void openSavePicker(byte[] pdf, String filename, JavaScriptReplyProxy reply) {
        if (pendingReply != reply || isDestroyed()) return;
        try {
            pendingPdf = pdf;
            savePdf.launch(filename);
        } catch (ActivityNotFoundException | SecurityException error) {
            finishSave(reply, "error", "Android could not open the file save dialog.");
        }
    }

    private void completeSave(Uri destination) {
        JavaScriptReplyProxy reply = pendingReply;
        byte[] pdf = pendingPdf;
        if (reply == null || pdf == null) return;
        if (destination == null) {
            finishSave(reply, "cancelled", null);
            return;
        }
        files.execute(() -> {
            try {
                if (!"content".equals(destination.getScheme())) throw new IOException();
                try (OutputStream stream = getContentResolver().openOutputStream(destination, "wt")) {
                    if (stream == null) throw new IOException();
                    stream.write(pdf);
                }
                runOnUiThread(() -> finishSave(reply, "saved", null));
            } catch (IOException | SecurityException error) {
                runOnUiThread(() -> finishSave(reply, "error", "The PDF could not be saved to that location."));
            }
        });
    }

    private void finishSave(JavaScriptReplyProxy reply, String status, String detail) {
        if (pendingReply != reply || isDestroyed()) return;
        pendingReply = null;
        pendingPdf = null;
        send(reply, status, detail);
    }

    private static void send(JavaScriptReplyProxy reply, String status, String detail) {
        String payload = "{\"status\":" + JSONObject.quote(status);
        if (detail != null) payload += ",\"message\":" + JSONObject.quote(detail);
        reply.postMessage(payload + "}");
    }

    @Override
    protected void onDestroy() {
        pendingReply = null;
        pendingPdf = null;
        files.shutdown();
        if (webView != null) {
            if (webView.getParent() instanceof ViewGroup parent) parent.removeView(webView);
            webView.destroy();
        }
        super.onDestroy();
    }
}
