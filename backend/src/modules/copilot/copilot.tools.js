/** Tool registry — the single list the model is shown. */

const { readTools } = require("./copilot.tools.read");
const { writeTools } = require("./copilot.tools.write");
const { memoryTools } = require("./copilot.tools.memory");

const ALL_TOOLS = [...readTools, ...memoryTools, ...writeTools];

const BY_NAME = new Map(ALL_TOOLS.map((tool) => [tool.name, tool]));

/** The shape the Anthropic API expects — no handlers, no `kind`. */
function toolDefinitions() {
  return ALL_TOOLS.map(({ name, description, input_schema }) => ({
    name,
    description,
    input_schema,
  }));
}

function getTool(name) {
  return BY_NAME.get(name) || null;
}

function isWriteTool(name) {
  return BY_NAME.get(name)?.kind === "write";
}

module.exports = { ALL_TOOLS, toolDefinitions, getTool, isWriteTool };
