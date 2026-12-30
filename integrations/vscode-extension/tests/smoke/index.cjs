const assert = require("node:assert");
const vscode = require("vscode");

exports.run = async () => {
  const extension = vscode.extensions.getExtension("bierman-collective.cirque-weather");
  assert.ok(extension, "extension is not installed");
  await extension.activate();
  assert.ok(extension.isActive, "extension did not activate");
  console.log(`Activated ${extension.id} ${extension.packageJSON.version} on VS Code ${vscode.version}`);
};
