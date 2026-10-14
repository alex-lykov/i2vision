import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

/**
 * UI/resource test: verifies the extension icon is present and correctly wired
 * into package.json. Catches the "icon is not there" regression where the
 * resource file is missing or the manifest points at a non-existent path.
 */
describe('Extension icon', () => {
    const extensionRoot = path.resolve(__dirname, '..', '..', '..');
    const packageJsonPath = path.join(extensionRoot, 'package.json');

    it('package.json is readable', () => {
        assert.ok(fs.existsSync(packageJsonPath), `package.json not found at ${packageJsonPath}`);
    });

    it('manifest declares an icon path', () => {
        const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
        const icon = pkg.icon ?? pkg?.contributes?.icon;
        assert.ok(icon, 'No "icon" entry declared in package.json');
        assert.strictEqual(typeof icon, 'string', '"icon" must be a string path');
    });

    it('declared icon file exists on disk', () => {
        const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
        const icon = pkg.icon ?? pkg?.contributes?.icon;
        assert.ok(icon, 'No icon declared to verify');
        const iconPath = path.join(extensionRoot, icon);
        assert.ok(
            fs.existsSync(iconPath),
            `Icon file referenced by package.json does not exist: ${iconPath}`
        );
        const stat = fs.statSync(iconPath);
        assert.ok(stat.size > 0, `Icon file is empty: ${iconPath}`);
    });

    it('bundled i2vision-icon.svg resource exists and is non-empty', () => {
        const svgPath = path.join(extensionRoot, 'resources', 'i2vision-icon.svg');
        assert.ok(fs.existsSync(svgPath), `Missing icon resource: ${svgPath}`);
        const svg = fs.readFileSync(svgPath, 'utf8');
        assert.ok(svg.trim().length > 0, 'Icon SVG is empty');
        assert.ok(/<svg[\s>]/i.test(svg), 'Icon file is not a valid SVG document');
    });
});
