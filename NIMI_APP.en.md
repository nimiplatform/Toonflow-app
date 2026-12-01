# Toonflow

Write a script, collect references and plan shots on one canvas. Text, image and video nodes save their results into the project, where you can edit them or use the media files in another editor.

## Make your first shot

1. Open **AI models** on Toonflow’s page in Nimi Home. Choose an available configuration for text, images or video. The connection control in Toonflow shows the current status and opens the model settings.
2. Choose **New project** and create an empty folder in the workspace. Double-click an empty part of the canvas and choose **Text**.
3. Describe the shot. For example, ask for a close-up on a rainy railway platform with one action and a sound cue. Generate the description and edit it in the node. Add image and video nodes to make the visual material. The selected model and references affect dimensions, duration and processing time.

You can also write in the conversation panel. If the selected configuration does not offer tool calling, the panel stays in writing mode. Select a tool-enabled configuration to operate the canvas.

## Projects and privacy

Desktop projects are stored under the Nimi data root in this app’s host profile, at `user-data/projects/<partition>/workspaces`. The folder picker shows the active path. Copy the entire project folder to back up its canvas JSON, text and media. Nimi stores the account’s workspace reference and media-job recovery information. Development registrations and local installations have separate host directories.

Local models process requests on the primary PC. Cloud models send prompts and reference media through the selected service. Community features, advertisements and the optional Toonflow account contact Toonflow’s online services. Upstream usage reporting is enabled by default and can be changed in privacy settings.

## Current availability

Text storyboards, still images and short videos have been verified on the Windows development carrier. The public Windows native binding requires the matching installed Nimi Runtime. Use the supervised development entry with a source-built Home. The web edition requires an admitted source, an online primary PC and user consent. Its official development source is awaiting admission. Some local post-production, speech and agent workflows are still being adapted.

HBAI-Ltd and contributors develop Toonflow under the MIT license. Include your Toonflow version, operating system, launch method and error when reporting a problem. [Report an issue](https://github.com/nimiplatform/Toonflow-app/issues)
