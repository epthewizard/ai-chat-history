const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');

const production = process.argv.includes('--production');

async function build() {
    // Build the extension
    await esbuild.build({
        entryPoints: ['./src/extension.ts'],
        bundle: true,
        outfile: './out/extension.js',
        external: ['vscode'],
        format: 'cjs',
        platform: 'node',
        sourcemap: !production,
        minify: production,
        target: 'node18',
        define: {
            'process.env.NODE_ENV': production ? '"production"' : '"development"'
        }
    });

    console.log('Build complete!');
}

build().catch((err) => {
    console.error(err);
    process.exit(1);
});
