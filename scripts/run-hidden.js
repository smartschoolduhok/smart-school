// Windows Script Host launcher (JScript, not Node): runs a command with no
// console window, waits for it, and exits with the command's own exit code.
// A visible console kills the job with 0xC000013A as soon as someone closes it.
// Usage: wscript.exe //B //Nologo //E:JScript run-hidden.js PROGRAM [ARG...]
var parts = [];
for (var i = 0; i < WScript.Arguments.length; i++) {
  // A trailing backslash would escape the closing quote, so double it.
  parts.push('"' + WScript.Arguments(i).replace(/(\\+)$/, '$1$1') + '"');
}
if (!parts.length) WScript.Quit(2);
WScript.Quit(WScript.CreateObject('WScript.Shell').Run(parts.join(' '), 0, true));
