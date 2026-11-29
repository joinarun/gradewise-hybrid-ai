import SwiftUI
import UIKit
import WebKit

@main
struct GradeWiseApp: App {
    var body: some Scene {
        WindowGroup {
            OfflineWorkspace()
                .preferredColorScheme(.light)
        }
    }
}

struct OfflineWorkspace: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WorkspaceViewController { WorkspaceViewController() }
    func updateUIViewController(_ controller: WorkspaceViewController, context: Context) {}
}

@MainActor
private final class ScriptBridge: NSObject, WKScriptMessageHandler {
    weak var workspace: WorkspaceViewController?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        workspace?.sharePDF(message)
    }
}

@MainActor
final class WorkspaceViewController: UIViewController, WKNavigationDelegate {
    private static let exportBridge = "gradeWiseExport"
    private static let maxPDFBytes = 32 * 1024 * 1024
    private var webView: WKWebView?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        guard let resources = Bundle.main.resourceURL?.appendingPathComponent("Web", isDirectory: true),
              FileManager.default.isReadableFile(atPath: resources.appendingPathComponent("index.html").path) else {
            showStartupError()
            return
        }

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(BundleSchemeHandler(root: resources), forURLScheme: BundleSchemeHandler.scheme)
        let bridge = ScriptBridge()
        bridge.workspace = self
        configuration.userContentController.add(bridge, name: Self.exportBridge)

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.navigationDelegate = self
        webView.scrollView.bounces = false
        webView.accessibilityIdentifier = "gradewise-workspace"
        #if DEBUG
        webView.isInspectable = true
        #endif
        self.webView = webView
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        webView.load(URLRequest(url: BundleSchemeHandler.index))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame == true, BundleSchemeHandler.owns(action.request.url),
              action.request.url?.path == BundleSchemeHandler.index.path else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        if (error as NSError).code != NSURLErrorCancelled { showStartupError() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: BundleSchemeHandler.index))
    }

    private func showStartupError() {
        let label = UILabel()
        label.text = "The offline GradeWise workspace could not open. Rebuild the app with its web bundle."
        label.textColor = .label
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.textAlignment = .center
        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 32),
            label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -32),
        ])
    }

    func sharePDF(_ message: WKScriptMessage) {
        guard message.name == Self.exportBridge, message.webView === webView, message.frameInfo.isMainFrame,
              BundleSchemeHandler.owns(message.frameInfo.request.url), BundleSchemeHandler.owns(webView?.url),
              presentedViewController == nil else { return }
        guard let body = message.body as? [String: Any], body.count == 2,
              let filename = body["filename"] as? String,
              filename.range(of: #"^[A-Za-z0-9][A-Za-z0-9_.-]{0,123}\.pdf$"#, options: [.regularExpression, .caseInsensitive]) != nil,
              let base64 = body["base64"] as? String,
              base64.utf8.count <= ((Self.maxPDFBytes + 2) / 3) * 4,
              let bytes = Data(base64Encoded: base64), bytes.count <= Self.maxPDFBytes,
              bytes.starts(with: Data("%PDF-".utf8)) else {
            showExportError()
            return
        }

        let manager = FileManager.default
        let folder = manager.temporaryDirectory.appendingPathComponent("GradeWise-\(UUID().uuidString)", isDirectory: true)
        let file = folder.appendingPathComponent(filename, isDirectory: false)
        do {
            try manager.createDirectory(at: folder, withIntermediateDirectories: false)
            try bytes.write(to: file, options: [.atomic, .completeFileProtection])
        } catch {
            try? manager.removeItem(at: folder)
            showExportError()
            return
        }

        let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        share.view.accessibilityIdentifier = "gradewise-pdf-share"
        share.popoverPresentationController?.sourceView = view
        share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        share.completionWithItemsHandler = { _, _, _, _ in try? manager.removeItem(at: folder) }
        present(share, animated: true)
    }

    private func showExportError() {
        let alert = UIAlertController(title: "Couldn’t share PDF", message: "GradeWise could not prepare the corrected PDF for sharing.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }
}
