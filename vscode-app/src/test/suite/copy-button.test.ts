import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

/**
 * UI regression test for the copy icon-button.
 *
 * Guards the "copy icon not rendering in any card" regression:
 *  1. The copy button markup must contain an inline <svg> with fill="currentColor".
 *  2. The stylesheet MUST contain a `.copy-card-button svg{...}` rule that
 *     enforces display/width/height — without it the SVG collapses to invisible
 *     (the button is the only content of the icon, so it paints as nothing).
 *
 * These are static assertions (no browser needed), so they run reliably in CI.
 */
describe('Copy icon-button', () => {
    const extensionRoot = path.resolve(__dirname, '..', '..', '..');
    const htmlPath = path.join(extensionRoot, 'resources', 'agent-tab.html');
    const webviewJsPath = path.join(extensionRoot, 'resources', 'webview.js');
    const cardTsPath = path.join(
        extensionRoot,
        'src',
        'webview',
        'components',
        'AgentOutputCard.ts'
    );

    it('stylesheet defines a .copy-card-button rule', () => {
        assert.ok(fs.existsSync(htmlPath), `Stylesheet not found: ${htmlPath}`);
        const html = fs.readFileSync(htmlPath, 'utf8');
        assert.ok(
            /\.copy-card-button\s*\{/.test(html),
            'Missing base .copy-card-button CSS rule in agent-tab.html'
        );
    });

    it('stylesheet forces the copy-button SVG to render (display/size)', () => {
        const html = fs.readFileSync(htmlPath, 'utf8');
        const m = html.match(/\.copy-card-button\s+svg\s*\{([^}]*)\}/i);
        assert.ok(
            m,
            'Missing `.copy-card-button svg{...}` rule — the icon will collapse to invisible. ' +
                'Add: .copy-card-button svg{display:inline-block;width:14px;height:14px;fill:currentColor}'
        );
        const body = m[1];
        assert.ok(/display\s*:/.test(body), '.copy-card-button svg must set `display`');
        assert.ok(/width\s*:/.test(body), '.copy-card-button svg must set `width`');
        assert.ok(/height\s*:/.test(body), '.copy-card-button svg must set `height`');
    });

    it('card renderer (AgentOutputCard.ts) emits a copy button with an inline SVG', () => {
        assert.ok(fs.existsSync(cardTsPath), `Renderer not found: ${cardTsPath}`);
        const src = fs.readFileSync(cardTsPath, 'utf8');
        assert.ok(
            /class="copy-card-button"/.test(src),
            'AgentOutputCard.ts no longer emits a .copy-card-button'
        );
        // The button must contain an SVG, not just an empty <button>.
        const btnBlock = src.match(/copy-card-button[\s\S]{0,400}?<\/button>/);
        assert.ok(btnBlock, 'Could not locate the copy-button block in AgentOutputCard.ts');
        assert.ok(/<svg[\s>]/i.test(btnBlock[0]), 'Copy button must contain an inline <svg> icon');
        assert.ok(
            /fill="currentColor"/.test(btnBlock[0]),
            'Copy icon SVG must use fill="currentColor" so it inherits theme color'
        );
    });

    it('bundled webview.js emits copy buttons with inline SVGs', () => {
        assert.ok(fs.existsSync(webviewJsPath), `Bundled webview not found: ${webviewJsPath}`);
        const js = fs.readFileSync(webviewJsPath, 'utf8');
        const buttons = js.match(/copy-card-button[\s\S]{0,400}?<\/button>/g) || [];
        assert.ok(buttons.length > 0, 'webview.js emits no .copy-card-button markup');
        for (const b of buttons) {
            assert.ok(/<svg[\s>]|copyCardContent|⧉/i.test(b), 'Copy button has no visible icon content');
        }
    });
});
