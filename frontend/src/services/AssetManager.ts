import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as https from 'https';

/**
 * CDN URL for Microsoft's quantum-viz.js library.
 * Pinned to the `latest` dist tag; the file is cached locally after first download.
 */
const QUANTUM_VIZ_URL =
    'https://unpkg.com/@microsoft/quantum-viz.js@latest/dist/quantum-viz.js';

/**
 * Ensures `quantum-viz.js` is present in the extension's global storage directory.
 *
 * - First call:  downloads the file from the CDN and saves it to disk.
 * - Later calls: no-op (file already present).
 *
 * Errors during download are surfaced as VS Code warning messages; the caller
 * should gracefully degrade (circuit rendering will not work until the file is
 * available).
 *
 * @param context  The extension context whose `globalStorageUri` is used as the
 *                 download target directory.
 */
export async function ensureQuantumVizAssets(
    context: vscode.ExtensionContext
): Promise<void> {
    const assetPath = path.join(context.globalStorageUri.fsPath, 'quantum-viz.js');

    // Already downloaded — nothing to do.
    if (fs.existsSync(assetPath)) {
        console.log('QUANTUM STUDIO – quantum-viz.js already present, skipping download.');
        return;
    }

    // Create the storage directory if it does not exist yet.
    if (!fs.existsSync(context.globalStorageUri.fsPath)) {
        fs.mkdirSync(context.globalStorageUri.fsPath, { recursive: true });
    }

    console.log('QUANTUM STUDIO – Downloading quantum-viz.js from CDN…');

    return new Promise<void>((resolve, reject) => {
        const file = fs.createWriteStream(assetPath);

        const request = https.get(QUANTUM_VIZ_URL, (response) => {
            // Follow a single redirect (unpkg often issues one).
            if (
                response.statusCode &&
                response.statusCode >= 300 &&
                response.statusCode < 400 &&
                response.headers.location
            ) {
                file.close();
                fs.unlink(assetPath, () => {});
                // Recursively re-call with the redirect target.
                https
                    .get(response.headers.location, (r2) => {
                        const f2 = fs.createWriteStream(assetPath);
                        r2.pipe(f2);
                        f2.on('finish', () => {
                            f2.close();
                            console.log('QUANTUM STUDIO – quantum-viz.js downloaded (after redirect).');
                            resolve();
                        });
                        f2.on('error', (err) => {
                            fs.unlink(assetPath, () => {});
                            reject(err);
                        });
                    })
                    .on('error', (err) => {
                        fs.unlink(assetPath, () => {});
                        reject(err);
                    });
                return;
            }

            response.pipe(file);
            file.on('finish', () => {
                file.close();
                console.log('QUANTUM STUDIO – quantum-viz.js downloaded successfully.');
                resolve();
            });
        });

        request.on('error', (err) => {
            fs.unlink(assetPath, () => {}); // Remove any partial file.
            console.error('QUANTUM STUDIO – Failed to download quantum-viz.js:', err);
            reject(err);
        });
    });
}

/**
 * Returns the absolute filesystem path to the cached `quantum-viz.js` file.
 *
 * @param context  The extension context providing `globalStorageUri`.
 */
export function getQuantumVizPath(context: vscode.ExtensionContext): string {
    return path.join(context.globalStorageUri.fsPath, 'quantum-viz.js');
}
