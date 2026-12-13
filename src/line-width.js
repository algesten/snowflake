const fs = require('fs').promises;
const path = require('path');
const { core, matchFilePattern, globFiles } = require('./utils');

// Parse line width rules from input string
function parseLineWidthRules(rulesStr) {
    const result = {
        patterns: [],
        default: 110
    };

    const parts = rulesStr.split(';');

    for (const part of parts) {
        if (part.startsWith('DEFAULT=')) {
            result.default = parseInt(part.substring(8), 10);
            continue;
        }

        const [pattern, widthStr] = part.split(':');
        if (pattern && widthStr) {
            const width = parseInt(widthStr, 10);
            if (!isNaN(width)) {
                result.patterns.push({ pattern, width });
            }
        }
    }

    return result;
}

// Check line width for all files
async function checkLineWidth(rules, rootDir = '.', prChanges = null) {
    // Find all files in the rootDir using the globFiles utility
    let files = await globFiles('**/*', rootDir);

    const violations = [];
    let success = true;

    // If PR changes are provided, filter files to only include changed files
    if (prChanges) {
        const changedFilePaths = Object.keys(prChanges);
        files = files.filter(file => {
            // Convert to relative path to match prChanges format
            const relativePath = path.relative(rootDir, file);
            return changedFilePaths.some(changedPath =>
                relativePath === changedPath || relativePath.endsWith(changedPath));
        });
    }

    for (const file of files) {
        try {
            const stats = await fs.stat(file);
            if (!stats.isFile()) continue;

            // Skip node_modules, .git, etc.
            if (file.includes('node_modules') || file.includes('.git')) continue;

            // Find matching rule
            let maxWidth = rules.default;
            for (const { pattern, width } of rules.patterns) {
                const filename = path.basename(file);
                if (matchFilePattern(filename, pattern)) {
                    maxWidth = width;
                    break;
                }
            }

            const content = await fs.readFile(file, 'utf8');
            const lines = content.split('\n');
            // Locate references in the whole file, even when only the URL changed.
            const referenceUrls = /\.(md|markdown)$/i.test(file) ? trailingReferenceUrls(lines) : null;

            // Get the relative path to match prChanges format
            const relativePath = path.relative(rootDir, file);

            for (let i = 0; i < lines.length; i++) {
                // If we have PR changes, only check lines that were added/modified
                if (prChanges && prChanges[relativePath]) {
                    const lineNumber = i + 1;
                    // Skip if this line wasn't modified in the PR
                    if (!prChanges[relativePath].additions.includes(lineNumber)) {
                        continue;
                    }
                }

                const line = lines[i];
                if (line.length > maxWidth && !referenceUrls?.has(i)) {
                    violations.push({
                        file,
                        line: i + 1,
                        length: line.length,
                        maxWidth,
                        content: line.length > 100 ? `${line.substring(0, 100)}...` : line
                    });
                    success = false;
                }
            }
        } catch (error) {
            core.warning(`Error processing file ${file}: ${error.message}`);
        }
    }

    return {
        success,
        violations,
        summary: `${violations.length} line width violations found`
    };
}

// Walk backwards until the first non-reference line. Local links can occur
// among the references, but only HTTP(S) destinations get a width exemption.
function trailingReferenceUrls(lines) {
    const urls = new Set();
    const label = /^ {0,3}\[(?!\s*\])[^[\]]+\]:[ \t]*(.*)$/;
    // A bare or angle-bracketed destination, optionally followed by a link title.
    const destination = /^(?:<([^<>]+)>|([^\s<>]+))(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?$/;

    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trimEnd();
        if (!line) continue;

        const urlLine = i;
        const match = label.exec(line);
        let value;
        if (match) {
            value = match[1];
        } else if (i > 0 && label.exec(lines[i - 1].trimEnd())?.[1] === '') {
            value = line.trimStart();
            i--;
        } else {
            break;
        }

        const target = destination.exec(value);
        if (!target) break;
        if (/^https?:\/\/\S+$/i.test(target[1] || target[2])) urls.add(urlLine);
    }

    return urls;
}

module.exports = {
    parseLineWidthRules,
    checkLineWidth
};