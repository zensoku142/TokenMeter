# 直接编译桌宠的判定表达式，用内存对象代替 WPF 画布和菜单。交互仍由宿主 --smoke-test 验证。
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '../pet_host'
$window = Get-Content -LiteralPath (Join-Path $root 'PetWindow.cs') -Encoding UTF8 -Raw
$drag = Get-Content -LiteralPath (Join-Path $root 'PetWindow.Drag.cs') -Encoding UTF8 -Raw
$notifications = Get-Content -LiteralPath (Join-Path $root 'PetWindow.Notifications.cs') -Encoding UTF8 -Raw
function Read-PetPredicate([string] $source, [string] $pattern) {
    $found = [regex]::Matches($source, $pattern)
    if ($found.Count -ne 1) { throw "Expected one expression for $pattern" }
    return $found[0].Groups[1].Value
}
$slots = Read-PetPredicate $drag 'PetAnimationSlotsReady =>\s*([^;]+);'
$wait = Read-PetPredicate $window 'while \(([^()]*PetAnimationSlotsReady)\) await Task.Delay'
$retry = Read-PetPredicate $window 'await Task.Delay\(50\);\s*if \(([^()]+)\) TrySnapPetToEdge\(edge\);'
$edge = Read-PetPredicate $notifications 'LogicalDockedEdge =>\s*([^;]+);'
$move = Read-PetPredicate $notifications 'CanMoveAutonomously =>\s*([^;]+);'
$repeat = Read-PetPredicate $window 'if \((requestedVisible [^()]+)\) break;'
$font = Read-PetPredicate $window 'message.TText.FontSize = ([^;]+);'
if ($drag -notmatch 'if \(!PetAnimationSlotsReady\) return false;') { throw 'Missing snap guard' }
Add-Type -TypeDefinition @"
using System;
public static class PetGuards {
    class IGraph {}
    class Grid { public object Tag; }
    class Pet { public Grid PetGrid = new Grid(), PetGrid2 = new Grid(); }
    class Menu { public bool IsOpen; }
    class Origin { public bool Edge; }
    enum Notice { None, Drink }

    public static void Check() {
        for (int mask = 0; mask < 8; ++mask) {
            var pet = new Pet();
            if ((mask & 1) != 0) pet.PetGrid.Tag = new IGraph();
            if ((mask & 2) != 0) pet.PetGrid2.Tag = new IGraph();
            bool closing = mask >= 4, PetAnimationSlotsReady = $slots;
            if ((!($wait) && ($retry)) != (mask == 3)) throw new Exception("startup " + mask);
        }
        bool?[] sides = { null, false, true };
        foreach (bool? side in sides)
        foreach (bool? manualDockedEdge in sides)
        foreach (bool? DockedEdge in sides)
        for (int m = 0; m < 1024; m++) {
            Origin notificationOrigin = side.HasValue ? new Origin { Edge = side.Value } : null;
            bool? LogicalDockedEdge = $edge;
            bool ready = (m&1)==0, visible = (m&2)==0, closing = (m&4)!=0;
            bool switchingCharacter = (m&8)!=0, notificationsSuspended = (m&16)!=0;
            bool allowMove = (m&32)==0, petPointerDown = (m&64)!=0, WhaleMotionActive = (m&128)!=0;
            var petMenu = new Menu { IsOpen = (m&256)!=0 };
            var activeNotice = (m&512)!=0 ? Notice.Drink : Notice.None;
            bool free = !side.HasValue && !manualDockedEdge.HasValue && !DockedEdge.HasValue;
            if (($move) != (m == 0 && free)) throw new Exception("movement " + m);
        }
        for (int trace = 0; trace < 256; ++trace) {
            bool visible = false;
            int changes = 0;
            for (int i = 0; i < 8; ++i) {
                bool requestedVisible = ((trace >> i) & 1) != 0;
                if ($repeat) continue;
                visible = requestedVisible;
                ++changes;
            }
            int edges = (trace ^ (trace << 1)) & 255, expected = 0;
            for (; edges != 0; edges &= edges-1) ++expected;
            if (changes != expected) throw new Exception("notification timer " + trace);
        }
        for (int size = 100; size <= 500; ++size)
            if (($font) * size / 500.0 < 14 - 1e-10) throw new Exception("font " + size);
    }
}
"@
[PetGuards]::Check()
Write-Output 'Passed 8 startup states, 27648 movement states, 256 visibility sequences and 401 sizes.'
