@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
if exist "%~dp0niceapi.exe" (
  "%~dp0niceapi.exe" --demo
  if errorlevel 1 pause
  exit /b
)
if exist "%~dp0target\release\niceapi.exe" (
  "%~dp0target\release\niceapi.exe" --demo
  if errorlevel 1 pause
  exit /b
)
set "NICE_NODE=node"
if exist "%~dp0runtime\node.exe" set "NICE_NODE=%~dp0runtime\node.exe"
"%NICE_NODE%" scripts/demo.js
if errorlevel 1 pause
