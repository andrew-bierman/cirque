"""Client-side MCP integration via google-genai + mcp Streamable HTTP."""

import asyncio
from google import genai
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client


async def main() -> None:
    async with streamablehttp_client("https://mcp.cirque.ski/mcp") as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            client = genai.Client()
            res = await client.aio.models.generate_content(
                model="gemini-2.5-flash",
                contents="Which Wasatch resorts have the most 48h snow on Cirque right now?",
                config=genai.types.GenerateContentConfig(tools=[session]),
            )
            print(res.text)


if __name__ == "__main__":
    asyncio.run(main())
