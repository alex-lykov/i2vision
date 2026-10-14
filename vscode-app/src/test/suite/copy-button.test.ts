import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

/**
 * UI regression test for the copy icon-button.
 *
 * Guards the "copy icon not rendering in any card" regression.
 *
 * IMPORTANT: the runtime agent cards are styled by the INJECTED stylesheet
 * `resources/webview-styles.js` (getCommonStyles()), NOT only by the inline
 * <style> in agent-tab.html. The original bug was that webview-styles.js had
 * NO `.copy-card-button svg` rule, so the SVG (the button's only content)
 * collapsed to invisible. This test asserts the rule exists in BOTH places.
 */
describe('Copy icon-button', () => {
    const extensionRoot = path.resolve(__dirname, '..', '..', '..');
    const htmlPath = path.join(extensionRoot, 'resources', 'agent-tab.html');
    const stylesJsPath = path.join(extensionRoot, 'resources', 'webview-styles.js');
    const webviewJsPath = path.join(extensionRoot, 'resources', 'webview.js');
    const cardTsPath = path.join(
        extensionRoot,
        'src',
        'webview',
        'components',
        'AgentOutputCard.ts'
    );

    const SVG_RULE = /\.copy-card-button\s+svg\s*\{([^}]*)\}/i;

    function assertSvgRule(src: string, where: string): void {
        const m = src.match(SVG_RULE);
        assert.ok(
            m,
            `Missing \`.copy-card-button svg{...}\` rule in ${where} — the icon will collapse to invisible.`
        );
        const body = m![1];
        assert.ok(/display\s*:/.test(body), `${where}: .copy-card-button svg must set display`);
        assert.ok(/width\s*:/.test(body), `${where}: .copy-card-button svg must set width`);
        assert.ok(/height\s*:/.test(body), `${where}: .copy-card-button svg must set height`);
    }

    it('agent-tab.html defines the copy-button base + SVG rules', () => {
        assert.ok(fs.existsSync(htmlPath), `Stylesheet not found: ${htmlPath}`);
        const html = fs.readFileSync(htmlPath, 'utf8');
        assert.ok(/\.copy-card-button\s*\{/.test(html), 'Missing .copy-card-button rule in agent-tab.html');
        assertSvgRule(html, 'agent-tab.html');
    });

    it('webview-styles.js (injected runtime styles) defines the SVG rule', () => {
        assert.ok(fs.existsSync(stylesJsPath), `Injected stylesheet not found: ${stylesJsPath}`);
        const js = fs.readFileSync(stylesJsPath, 'utf8');
        assert.ok(
            /\.copy-card-button\s*\{/.test(js),
            'Missing .copy-card-button base rule in webview-styles.js (the injected runtime stylesheet)'
        );
        assertSvgRule(js, 'webview-styles.js');
    });

    it('card renderer (AgentOutputCard.ts) emits a copy button with an inline SVG', () => {
        assert.ok(fs.existsSync(cardTsPath), `Renderer not found: ${cardTsPath}`);
        const src = fs.readFileSync(cardTsPath, 'utf8');
        assert.ok(/class="copy-card-button"/.test(src), 'AgentOutputCard.ts no longer emits a .copy-card-button');
        const btnBlock = src.match(/copy-card-button[\s\S]{0,400}?<\/button>/);
        assert.ok(btnBlock, 'Could not locate the copy-button block in AgentOutputCard.ts');
        assert.ok(/<svg[\s>]/i.test(btnBlock![0]), 'Copy button must contain an inline <svg> icon');
        assert.ok(/fill="currentColor"/.test(btnBlock![0]), 'Copy icon SVG must use fill="currentColor"');
    });

    it('bundled webview.js emits copy buttons with visible icon content', () => {
        assert.ok(fs.existsSync(webviewJsPath), `Bundled webview not found: ${webviewJsPath}`);
        const js = fs.readFileSync(webviewJsPath, 'utf8');
        const buttons = js.match(/copy-card-button[\s\S]{0,400}?<\/button>/g) || [];
        assert.ok(buttons.length > 0, 'webview.js emits no .copy-card-button markup');
        for (const b of buttons) {
            assert.ok(/<svg[\s>]|copyCardContent|⧉/i.test(b), 'Copy button has no visible icon content');
        }
    });
});
