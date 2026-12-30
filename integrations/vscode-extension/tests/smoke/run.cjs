// Loads the built extension into a real VS Code and activates it. CI runs this under xvfb.
const path = require("node:path");
const { runTests } = require("@vscode/test-electron");

runTests({
  version: process.env.VSCODE_VERSION || "stable",
  extensionDevelopmentPath: path.resolve(__dirname, "../.."),
  extensionTestsPath: path.resolve(__dirname, "index.cjs"),
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
