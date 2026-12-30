# Cirque Mountain Weather

Mountain snowfall forecasts by elevation band, inside VS Code chat. Free, no account, no API key.

## Chat participant

Type `@cirque` in the Chat view.

| Ask | You get |
|---|---|
| `@cirque /forecast alta` | Base, mid and summit snowfall for the next 24 and 48 hours |
| `@cirque /powder` | The resorts with the most snow coming in 7 days, with 48-hour totals |
| `@cirque /corridor little cottonwood` | Closure, traction, alerts and travel times for a canyon road |
| `@cirque /accuracy` | Live verification results for the Cirque models and others |

## Tools for agent mode

The extension also registers the Cirque remote MCP server (`https://mcp.cirque.ski/mcp`), so agent mode can search resorts, read forecasts and observations, and check travel corridors.

## Road and safety information

A road status of "unknown" does not mean a road is clear or open. Forecasts and road data can be late or wrong. Follow posted signs, officials and avalanche bulletins.

## Data and privacy

What you type after `@cirque` is used to look up a resort or corridor: resort search text is sent to `api.cirque.ski`. Agent mode tool calls go to `mcp.cirque.ski`. The extension has no telemetry and stores nothing. See the [privacy policy](https://cirque.ski/privacy).

## Links

[cirque.ski](https://cirque.ski) · [Source](https://github.com/andrew-bierman/cirque) · [Report a problem](https://github.com/andrew-bierman/cirque/issues) · GPL-3.0-or-later
