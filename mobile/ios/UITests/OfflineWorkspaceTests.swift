import XCTest

final class OfflineWorkspaceTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testSampleGradesAndSharesCorrectedPDF() throws {
        let app = XCUIApplication()
        app.launch()
        let web = app.webViews.firstMatch
        let exam = web.links["Biology practice assessment"].firstMatch
        XCTAssertTrue(exam.waitForExistence(timeout: 30), "The bundled exam list should load offline")
        exam.tap()

        let paper = web.links.matching(NSPredicate(format: "label IN %@", ["DEMO-1024", "Open paper DEMO-1024"])).firstMatch
        XCTAssertTrue(paper.waitForExistence(timeout: 10))
        paper.tap()

        let evaluate = web.buttons["Evaluate paper"]
        XCTAssertTrue(evaluate.waitForExistence(timeout: 15), "The local scan should render")
        evaluate.tap()

        let correctedPDF = web.buttons["Corrected PDF"]
        XCTAssertTrue(correctedPDF.waitForExistence(timeout: 20), "Sample evaluation should complete offline")
        let score = web.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "11 / 12")).firstMatch
        XCTAssertTrue(score.exists, "The sample paper should receive 11 out of 12 marks")
        correctedPDF.tap()

        let shareTitle = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "corrected-DEMO-1024")).firstMatch
        XCTAssertTrue(shareTitle.waitForExistence(timeout: 15), "The native share sheet should contain the corrected PDF")
    }
}
