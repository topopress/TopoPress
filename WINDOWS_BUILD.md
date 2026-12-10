# Building TopoPress as a Windows `.exe`

TopoPress includes an Electron desktop wrapper so you can package the entire app (UI, local tile/GeoTIFF/contour server, and MBTiles SQLite packager) into a standalone Windows `.exe` that runs locally without needing Node.js installed on the end user's PC.

## Option A: Build Automatically on GitHub (No Local Build Tools Needed)

1. Push this repository to GitHub.
2. Open your repository on GitHub and go to the **Actions** tab.
3. Click **Build Windows EXE** in the left sidebar, then click **Run workflow**.
4. Wait ~3–5 minutes for the Windows build to finish, then download **TopoPress-Windows-EXE** from the workflow's **Artifacts** section.
   - `TopoPress-1.0.0-Portable.exe` — Single portable file (double-click to run, no install required).
   - `TopoPress-1.0.0-Setup.exe` — Standard Windows installer with Start Menu and Desktop shortcuts.
5. *(Optional)* Pushing a version tag like `git tag v1.0.0 && git push origin v1.0.0` also attaches both `.exe` files automatically to a GitHub Release.

## Option B: Build Locally on a Windows PC

1. Install **Node.js 22 LTS** from [nodejs.org](https://nodejs.org/).
2. Open Command Prompt or PowerShell inside this project folder and run:
   ```bash
   npm install
   npm run dist:win
   ```
   *(Or run `npm run dist:win:portable` for only the single portable `.exe`, or `npm run dist:win:installer` for only the Setup installer.)*
3. Your `.exe` files will be created in the `release/` folder.

> **Note on Windows SmartScreen:** Because self-built `.exe` files are not signed with a paid code-signing certificate, Windows Defender SmartScreen may show "Windows protected your PC" on first launch. Click **More info → Run anyway**.
