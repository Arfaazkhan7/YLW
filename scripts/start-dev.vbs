Option Explicit

Dim shell, filesystem, projectRoot, command
Set shell = CreateObject("WScript.Shell")
Set filesystem = CreateObject("Scripting.FileSystemObject")
projectRoot = filesystem.GetParentFolderName(filesystem.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = projectRoot
command = "cmd.exe /c ""npm.cmd run dev"""
shell.Run command, 0, False
