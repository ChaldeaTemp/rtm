import type { ResolvedCommand } from "./process-tree.js";

// The Windows npm shim spawns cmd -> node -> mimo.exe. Limit the whole job
// before starting the shim. No polling of system PIDs or process-name kills.
const bootstrap = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
 Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static class RtmJob {
 [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h,int t,IntPtr buf,uint len);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr h,IntPtr pid);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr h,int t,IntPtr buf,uint len,IntPtr ret);
 static IntPtr job,buf;
 // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on 64-bit Windows.
 public static void Limit(long bytes) {
   if(IntPtr.Size!=8) throw new NotSupportedException("MiMo requires 64-bit PowerShell");
   job=CreateJobObject(IntPtr.Zero,null);
   buf=Marshal.AllocHGlobal(144);
   Marshal.Copy(new byte[144],0,buf,144);
   Marshal.WriteInt32(buf,16,0x2200); // KILL_ON_JOB_CLOSE | JOB_MEMORY
   Marshal.WriteInt64(buf,120,bytes);
   if(job==IntPtr.Zero || !SetInformationJobObject(job,9,buf,144) ||
     !AssignProcessToJobObject(job,System.Diagnostics.Process.GetCurrentProcess().Handle))
       throw new Win32Exception(Marshal.GetLastWin32Error());
 }
 public static System.Threading.Thread Copy(System.IO.Stream input,System.IO.Stream output,bool close) {
   var worker = new System.Threading.Thread(delegate(){
     var data = new byte[16384];
     try {
       int n;
       while((n=input.Read(data,0,data.Length))>0) {output.Write(data,0,n);output.Flush();}
     } catch(System.IO.IOException){} catch(ObjectDisposedException){}
     finally{if(close)try {output.Close();}catch(System.IO.IOException){}}
   });
   worker.IsBackground=true;
   worker.Start();
   return worker;
 }
 public static long Peak() {
   return QueryInformationJobObject(job,9,buf,144,IntPtr.Zero)? Marshal.ReadInt64(buf,136):0;
 }
}
'@
 $limit=[long]$env:RTM_JOB_BYTES
 [RtmJob]::Limit($limit)
 [Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
 [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
 $info=New-Object System.Diagnostics.ProcessStartInfo
 $info.FileName=$env:RTM_JOB_EXE
 $info.Arguments=$env:RTM_JOB_ARGS
 $info.UseShellExecute=$false
 $info.CreateNoWindow=$true
 $env:RTM_JOB_EXE=$env:RTM_JOB_ARGS=$env:RTM_JOB_BYTES=$null
 $info.RedirectStandardInput=$info.RedirectStandardOutput=$info.RedirectStandardError=$true
 $p=[Diagnostics.Process]::Start($info)
 $inThread=[RtmJob]::Copy([Console]::OpenStandardInput(),$p.StandardInput.BaseStream,$true)
 $out=[RtmJob]::Copy($p.StandardOutput.BaseStream,[Console]::OpenStandardOutput(),$false)
 $err=[RtmJob]::Copy($p.StandardError.BaseStream,[Console]::OpenStandardError(),$false)
 while(!$p.WaitForExit(500)){
   if([RtmJob]::Peak() -gt $limit*.95){[Console]::Error.WriteLine("RTM_MIMO_MEMORY_LIMIT");exit 86}
 }
 [void]$out.Join(1500)
 [void]$err.Join(1500)
 if($p.ExitCode -ne 0 -and [RtmJob]::Peak() -gt $limit*.85){[Console]::Error.WriteLine("RTM_MIMO_MEMORY_LIMIT");exit 86}
 exit $p.ExitCode
} catch { [Console]::Error.WriteLine("MiMo memory guard: "+$_.Exception.Message);exit 87 }
`;

function quote(arg: string) {
  if (arg && !/[\s"]/.test(arg)) return arg;
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

export function guardMimo(command: ResolvedCommand, mb = Number(process.env.RTM_MIMO_MEMORY_MB)): ResolvedCommand {
  const limit = Number.isInteger(mb) && mb >= 512 && mb <= 16384 ? mb : 3072;
  const args = command.args.map(quote);
  if (command.entrypointFile && command.args[2] === "/c") {
    args.splice(3, args.length - 3, '"' + args.slice(3).join(" ") + '"');
  }
  return {
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(bootstrap, "utf16le").toString("base64")],
    env: { ...command.env, RTM_JOB_BYTES: String(limit * 1048576), RTM_JOB_EXE: command.command, RTM_JOB_ARGS: args.join(" ") },
  };
}
