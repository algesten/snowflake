const fs = require('fs').promises;
const path = require('path');
const { core, globFiles } = require('./utils');

// Check Rust import style
async function checkRustImports(rootPath = '.', prChanges = null, ignoredPatterns = []) {
    let files = [];
    const violations = [];
    let success = true;

    // Check if rootPath is a directory or a file
    const stats = await fs.stat(rootPath);
    if (stats.isDirectory()) {
        // If directory, get all .rs files
        files = await globFiles('**/*.rs', rootPath);
    } else if (stats.isFile() && rootPath.endsWith('.rs')) {
        // If it's a single Rust file
        files = [rootPath];
    } else {
        // Not a directory or .rs file
        return {
            success: true,
            violations: [],
            summary: 'No Rust files to check'
        };
    }

    // If PR changes are provided, filter files to only include changed Rust files
    if (prChanges) {
        const changedRustFiles = Object.keys(prChanges)
            .filter(file => file.endsWith('.rs'))
            .map(normalizeMatchValue);
        files = files.filter(file => {
            const relativePath = resolveNormalizedRelativePath(rootPath, file);
            return changedRustFiles.some(changedPath =>
                relativePath === changedPath || relativePath.endsWith(changedPath));
        });
    }

    for (const file of files) {
        try {
            const relativePath = resolveNormalizedRelativePath(rootPath, file);

            if (shouldIgnore(relativePath, ignoredPatterns)) {
                continue;
            }

            const content = await fs.readFile(file, 'utf8');
            const lines = content.split('\n');

            let inMultilineUse = false;
            let useStartLine = -1;
            let useContent = [];

            // Only check use statements where at least one line was modified in the PR
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i].trim();
                const lineNumber = i + 1;

                // Start of a use / pub use / pub(crate) use statement
                if (isMultilineUseStart(line)) {
                    inMultilineUse = true;
                    useStartLine = lineNumber;
                    useContent = [line];
                }
                // Continuation of a multiline use
                else if (inMultilineUse) {
                    useContent.push(line);

                    // End of the multiline use statement
                    if (line.includes('}')) {
                        // Check if any lines in this use statement were modified
                        let shouldCheck = !prChanges; // Check all if no PR changes provided

                        const fileChanges = getChangesForFile(prChanges, relativePath);
                        if (fileChanges) {
                            // Check if any line in this block was modified
                            for (let j = useStartLine; j <= lineNumber; j++) {
                                if (fileChanges.additions.includes(j)) {
                                    shouldCheck = true;
                                    break;
                                }
                            }
                        }

                        if (shouldCheck) {
                            violations.push({
                                file,
                                lineStart: useStartLine,
                                lineEnd: lineNumber,
                                content: useContent.join('\n')
                            });
                            success = false;
                        }

                        inMultilineUse = false;
                    }
                }
            }
        } catch (error) {
            core.warning(`Error processing file ${file}: ${error.message}`);
        }
    }

    return {
        success,
        violations,
        summary: `${violations.length} multi-line use statements found`
    };
}

function isMultilineUseStart(line) {
    // Match `use`, `pub use`, `pub(crate) use`, `pub(in path) use`, etc.
    return /^(?:pub(?:\([^)]*\))?\s+)?use\s/.test(line)
        && line.includes('{')
        && !line.includes('}');
}

function resolveNormalizedRelativePath(rootPath, file) {
    const relativePath = resolveRelativePath(rootPath, file);
    return normalizeMatchValue(relativePath);
}

function resolveRelativePath(rootPath, file) {
    const relativePath = path.relative(rootPath, file);
    if (!relativePath) {
        return path.basename(file);
    }
    return relativePath;
}

function getChangesForFile(prChanges, relativePath) {
    if (!prChanges) {
        return null;
    }

    if (prChanges[relativePath]) {
        return prChanges[relativePath];
    }

    const altPath = relativePath.replace(/\//g, path.sep);
    if (prChanges[altPath]) {
        return prChanges[altPath];
    }

    return null;
}

function shouldIgnore(relativePath, patterns) {
    if (!patterns || patterns.length === 0) {
        return false;
    }

    const normalizedPath = normalizeMatchValue(relativePath);

    for (const pattern of patterns) {
        const normalizedPattern = normalizeMatchValue(pattern);
        if (!normalizedPattern) {
            continue;
        }

        if (matchesPattern(normalizedPath, normalizedPattern)) {
            return true;
        }
    }

    return false;
}

function matchesPattern(normalizedPath, normalizedPattern) {
    if (!normalizedPattern.includes('/')) {
        const parts = normalizedPath.split('/');
        const baseName = parts[parts.length - 1];
        return wildcardMatch(baseName, normalizedPattern, false);
    }

    return wildcardMatch(normalizedPath, normalizedPattern, true);
}

function wildcardMatch(value, pattern, isPathPattern) {
    const escaped = escapeRegExp(pattern);

    if (!isPathPattern) {
        const regex = new RegExp(`^${escaped.replace(/\\\*/g, '.*')}$`);
        return regex.test(value);
    }

    const placeholder = '__SNOWFLAKE_DOUBLE_STAR__';
    let regexPattern = escaped.replace(/\\\*\\\*/g, placeholder);
    regexPattern = regexPattern.replace(/\\\*/g, '[^/]*');
    regexPattern = regexPattern.replace(new RegExp(placeholder, 'g'), '.*');

    const regex = new RegExp(`^${regexPattern}$`);
    return regex.test(value);
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeMatchValue(value) {
    if (!value) {
        return '';
    }

    return value
        .replace(/\\/g, '/')
        .replace(/^(\.\/)+/, '');
}

module.exports = {
    checkRustImports
};