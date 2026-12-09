# Toonflow

Write a script, lay out shots, and collect visual references and voiceovers on one canvas. Each project's folder holds its editable text, images and videos so you can continue working or bring the files into an editor.

## Make your first shot

1. Choose a model for the task you want to run. **AI models** opens Nimi Home on desktop. On the web, open **AI models** in the top bar. For a text shot, select **Script & storyboard** and apply your computer's current local model.
2. Select **New project** and choose an empty folder. Double-click the canvas, add a **Text** node, describe the shot and select **Generate**. You can edit the result in the node.
3. Add an **Image** node and upload a reference. Under **More**, use the hand skeleton tool in the drawing references menu to create a transparent pose guide. Use the photo-to-normal-map tool in the materials menu to preview texture detail, adjust strength, and choose OpenGL or DirectX. Each result becomes a separate image node you can compare with the original or download.

On desktop, the chat panel also supports writing. Choose a model that supports tool calls if you want the assistant to change the canvas. For pose references, use a clear image with visible palms and fingers.

## Projects and privacy

Project files and media stay on your primary computer. The folder picker shows their location. To back up a project, copy the entire folder. The web workspace requires a Nimi sign-in, Toonflow running on the primary computer, and permission in Nimi Home to access that workspace. You can keep editing a draft during a temporary disconnect and generate again after reconnecting. Signing out closes this workspace.

Local models process materials on your computer. Cloud models send the prompt and required references to the service you selected. Toonflow's optional business account and community services are separate from Nimi model settings. You can change usage reporting in privacy settings.

Some audio, post-production and automation features require additional models or desktop tools. When reporting a problem, include your version, the entry you used and the error shown. You can keep private materials out of the report. [Report an issue](https://github.com/nimiplatform/Toonflow-app/issues)
