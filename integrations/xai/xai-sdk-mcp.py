"""xAI native Python SDK (xai-sdk) remote MCP integration for Cirque."""

import os
from xai_sdk import Client
from xai_sdk.chat import user
from xai_sdk.tools import mcp

client = Client(api_key=os.getenv("XAI_API_KEY"))
chat = client.chat.create(
    model="grok-4.3",
    tools=[
        mcp(
            server_url="https://mcp.cirque.ski/mcp",
            server_label="cirque",
            server_description="Elevation-calibrated mountain snowfall forecasts, SNOTEL observations, and canyon travel corridors",
        )
    ],
)
chat.append(user("Compare 48h snowfall and SNOTEL observations for Alta and Jackson Hole."))
print(chat.sample().content)
