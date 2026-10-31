"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.ensureQuantumVizAssets = ensureQuantumVizAssets;
exports.getQuantumVizPath = getQuantumVizPath;
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const https = __importStar(require("https"));
/**
 * CDN URL for Microsoft's quantum-viz.js library.
 * Pinned to the `latest` dist tag; the file is cached locally after first download.
 */
const QUANTUM_VIZ_URL = 'https://unpkg.com/@microsoft/quantum-viz.js@latest/dist/quantum-viz.js';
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
async function ensureQuantumVizAssets(context) {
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
    return new Promise((resolve, reject) => {
        const file = fs.createWriteStream(assetPath);
        const request = https.get(QUANTUM_VIZ_URL, (response) => {
            // Follow a single redirect (unpkg often issues one).
            if (response.statusCode &&
                response.statusCode >= 300 &&
                response.statusCode < 400 &&
                response.headers.location) {
                file.close();
                fs.unlink(assetPath, () => { });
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
                        fs.unlink(assetPath, () => { });
                        reject(err);
                    });
                })
                    .on('error', (err) => {
                    fs.unlink(assetPath, () => { });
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
            fs.unlink(assetPath, () => { }); // Remove any partial file.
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
function getQuantumVizPath(context) {
    return path.join(context.globalStorageUri.fsPath, 'quantum-viz.js');
}
//# sourceMappingURL=AssetManager.js.map