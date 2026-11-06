/*
    Neverending derby by Laronic, AmyrAhmady (iAmir) 2024
*/
#include <open.mp>

#define COLOR_WHITE                          (0xFFFFFFFF)
#define COLOR_RIGHTGRAY                      (0xAAAAAAFF)

#define COL_WHITE                            "{FFFFFF}"
#define COL_LIGHTGRAY                        "{AAAAAA}"

#define DERBY_MIN_Z                          (98.8186)
#define DERBY_VEHICLE_CHANGE_AFTER_X_MINUTES (10)

// M5 dialog proof: /dlg shows a LIST, /dlgi an INPUT dialog (dialog-proof.ts)
#define DIALOG_PROOF_LIST                     (900)
#define DIALOG_PROOF_INPUT                    (901)

// M5 pickup proof: /pickups spawns one pickup of each family AT the player
// (pickup-proof.ts walks onto each). INVALID_PICKUP_ID is not in the omp includes.
#define PICKUP_PROOF_COUNT                    (4)
#define PICKUP_PROOF_INVALID                  (-1)

// M5 textdraw proof: /td shows a HUD-corner global textdraw (RPC 134), /td2 a
// box+list one, /tds re-strings the first (RPC 105 — omp pushes it to every
// player the draw is shown to, textdraw.hpp setText), /tdh hides both (RPC 135).
// Globals show per player via TextDrawShowForPlayer; textdraw colours are
// 0xRRGGBBAA (omp reads them with Colour::FromRGBA — NOT the usual 0xAARRGGBB).
#define TEXTDRAW_PROOF_COUNT                  (2)

// M5-8 world-markers proof: static + attached 3D labels (RPC 36/58), gang
// zones incl. one flashing (108/120/121/85), checkpoints + race checkpoints
// (107/37/38/39 — entry detection is SERVER-side, OnPlayerEnterCheckpoint is
// the oracle), map icons (56/144), and the client-owned corpse money drop
// (SetDeathDropAmount seeds clients; the server creates NO pickup).
#define MARKERS_LABEL_ID_NEAR                 (1)
#define MARKERS_LABEL_FAR_DRAWDIST            (40.0)
#define MARKERS_GZ_COUNT                      (2)
#define MARKERS_CP_RADIUS                     (5.0)
#define MARKERS_RACECP_RADIUS                 (6.0)
#define MARKERS_ICON_ID                       (1)
#define DEATH_DROP_AMOUNT                     (5000)

new
    gDcFreezeGeneration[MAX_PLAYERS],
    gPmTrace[MAX_PLAYERS],
    gPmDriverUpdates[MAX_PLAYERS],
    gPmPassengerUpdates[MAX_PLAYERS],
    gPmFootUpdates[MAX_PLAYERS],
    bool:gVoActive[MAX_PLAYERS],
    gVoDeaths[MAX_PLAYERS],
    gVoCause[MAX_PLAYERS],
    gVoKiller[MAX_PLAYERS] = {INVALID_PLAYER_ID, ...},
    gVcVehicle[MAX_PLAYERS] = {INVALID_VEHICLE_ID, ...},
    bool:gVcActive[MAX_PLAYERS],
    bool:gVcBlocked[MAX_PLAYERS],
    bool:gSdActive[MAX_PLAYERS],
    gPlayWall[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gPlayBlock[MAX_PLAYERS] = {INVALID_VEHICLE_ID, ...},
    gPlayCar[MAX_PLAYERS] = {INVALID_VEHICLE_ID, ...},
    gPlayTrace[MAX_PLAYERS],
    gPlayTraceTag[MAX_PLAYERS][40],
    gVehicleProof[MAX_PLAYERS] = {INVALID_VEHICLE_ID, ...},
    gVehicleProofUpdates[MAX_PLAYERS],
    gVehicleProofWall[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    bool:gRiderWaterProof[MAX_PLAYERS],
    gRiderWaterFootUpdates[MAX_PLAYERS],
    bool:gFallProof[MAX_PLAYERS],
    gFallProofUpdates[MAX_PLAYERS],
    gFallProofHits[MAX_PLAYERS],
    gFallProofDeaths[MAX_PLAYERS],
    gFallProofCause[MAX_PLAYERS],
    gFallProofKiller[MAX_PLAYERS] = {INVALID_PLAYER_ID, ...},
    gParaFloor[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gColdProofFloor[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    bool:gColdProofActive[MAX_PLAYERS],
    gColdProofSequence[MAX_PLAYERS],
    gColdProofModel[MAX_PLAYERS],
    gColdProofUpdates[MAX_PLAYERS],
    gEr7Parent[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gEr7Child[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gEr7Fixed[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gEr7Nested[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gEr7VehicleObject[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gEr7PlayerObject[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gEr7Vehicle[MAX_PLAYERS] = {INVALID_VEHICLE_ID, ...},
    gErColNative[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gErColAddon[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gErColWall[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gErColMissing[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gErAddonActor[MAX_PLAYERS] = {INVALID_ACTOR_ID, ...},
    gErMaterialPlayer[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gErMaterialBaseline[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gErMaterialGlobal[MAX_PLAYERS] = {INVALID_OBJECT_ID, ...},
    gProofPickupID[PICKUP_PROOF_COUNT] = {PICKUP_PROOF_INVALID, ...},
    gProofPickupModel[PICKUP_PROOF_COUNT] = {1240, 1242, 1212, 348},
    Text:gProofTextDraw[TEXTDRAW_PROOF_COUNT] = {Text:INVALID_TEXT_DRAW, ...},
    gProofTextDrawChanges = 0,
    Text3D:gMarkersLabelNear = Text3D:INVALID_3DTEXT_ID,
    Text3D:gMarkersLabelFar = Text3D:INVALID_3DTEXT_ID,
    PlayerText3D:gMarkersPlayerLabel[MAX_PLAYERS] = {PlayerText3D:INVALID_3DTEXT_ID, ...},
    gMarkersGangZone[MARKERS_GZ_COUNT] = {INVALID_GANG_ZONE, ...}
;

forward DcUnfreezeAfterHold(playerid, generation);
forward IsHiddenAction(playerid, generation, action);
forward DerbyBoundsTimer();
forward DerbyChangeSpawnVehicleTimer();

enum E_DERBY_VEHICLE_DATA
{
    E_DERBY_VEHICLE_DATA_MODELID,
    E_DERBY_VEHICLE_DATA_NAME[17]
}

enum E_DERBY_SPECTATE_DATA
{
    Float:E_DERBY_SPECTATE_CAMERA_POS[3],
    Float:E_DERBY_SPECTATE_CAMER_LOOK_AT[3]
}

new const
    Float:gDerbyVehicleSpawnPos[][] =
    {
        // x        y          z         a
        {-286.0154, 2170.4055, 113.1998, 24.9575},
        {-282.2158, 2171.8750, 113.0660, 356.8835},
        {-277.9834, 2171.0759, 112.9337, 324.5068},
        {-275.2377, 2167.6433, 112.9016, 315.8257},
        {-282.1338, 2164.4744, 113.1198, 340.6168}
    },
    gDerbyVehicleData[][E_DERBY_VEHICLE_DATA] =
    {
        // modelid        name
        {423,             "Mr. Whoopee"},
        {424,             "BF Injection"},
        {431,             "Bus"},
        {470,             "Patriot"},
        {489,             "Rancher"},
        {494,             "Hotring Racer"},
        {495,             "Sandking"},
        {500,             "Mesa"},
        {504,             "Bloodring Banger"},
        {568,             "Bandito"},
        {573,             "Dune"}
    },
    Float:gDerbySpectateLocations[][E_DERBY_SPECTATE_DATA] =
    {
        //{x         y          z       }, {x          y          z       }
        {{-491.6039, 2507.6335, 192.6075}, {-490.9164, 2506.9109, 192.2130}},
        {{129.4124,  2392.3538, 208.0453}, {128.5621,  2391.8315, 207.6809}},
        {{59.2768,   2085.0254, 215.9476}, {58.7588,   2085.8782, 215.5232}},
        {{-388.2449, 2133.5051, 179.3613}, {-387.4951, 2134.1648, 178.9019}}
    }
;

new
    gDerbySpawnVehicleID = 495,

    gPlayerVehicleID[MAX_PLAYERS] = {INVALID_VEHICLE_ID, ...},
    gPlayerInternalClassID[MAX_PLAYERS char],
    gPlayerSpectateLocationIdx[MAX_PLAYERS char],
    // M5-10 (S2) actor proof: the one proof actor (/actor creates, /actorh destroys).
    gProofActor = INVALID_ACTOR_ID
;

main()
{
    print("Gamemode");
    print("---------");
    print("  Neverending-derby by Laronic, AmyrAhmady (iAmir) 2024");
    print(" ");
}

public OnGameModeInit()
{
    SetGameModeText("Neverending Derby");
    EnableStuntBonusForAll(false);

    SetWeather(18);
    SetWorldTime(20);

    // M5-8 death-drop proof: the drop amount comes from server config
    // (`game.death_drop_amount` in omp-server/config.json — the pawn
    // SetDeathDropAmount native is deprecated out of open.mp's include). It
    // seeds EVERY client via PlayerInit; the server itself creates NO pickup
    // on death — clients spawn the drop locally at remote corpses and claim
    // it by pushing packet 205.

    // Check if anyone is below DERBY_MIN_Z every 3 seconds
    SetTimer("DerbyBoundsTimer", (3 * 1000), true);

    // Change spawn vehicle every x minutes
    SetTimer("DerbyChangeSpawnVehicleTimer", (DERBY_VEHICLE_CHANGE_AFTER_X_MINUTES * 60000), true);

    // M5 class-selection proof: SIX classes with DISTINCT skins (0 CJ, 7,
    // 46, 101, 102, 287 army — all valid SA-MP model ids) at the existing
    // spawn area, each with a distinct weapon (22..27 = Colt45, Silenced,
    // Deagle, Shotgun, Sawnoff, Combat) + ammo so the proof can verify the
    // RPC 128 Weapons/Ammos carriage too. Order = class id 0..5 (class-proof.ts).
    AddPlayerClass(0,   -279.9328, 2166.9966, 106.6839, 269.1425, WEAPON:22, 100, WEAPON_FIST, 0, WEAPON_FIST, 0);
    AddPlayerClass(7,   -279.9328, 2166.9966, 106.6839, 269.1425, WEAPON:23, 101, WEAPON_FIST, 0, WEAPON_FIST, 0);
    AddPlayerClass(46,  -279.9328, 2166.9966, 106.6839, 269.1425, WEAPON:24, 102, WEAPON_FIST, 0, WEAPON_FIST, 0);
    AddPlayerClass(101, -279.9328, 2166.9966, 106.6839, 269.1425, WEAPON:25, 103, WEAPON_FIST, 0, WEAPON_FIST, 0);
    AddPlayerClass(102, -279.9328, 2166.9966, 106.6839, 269.1425, WEAPON:26, 104, WEAPON_FIST, 0, WEAPON_FIST, 0);
    AddPlayerClass(287, -279.9328, 2166.9966, 106.6839, 269.1425, WEAPON:27, 105, WEAPON_FIST, 0, WEAPON_FIST, 0);

    CreateObject(18450, -138.88177, 2289.22510, 113.03210,   -0.90000, -9.22000, -20.04000);
    CreateObject(18450, -213.29880, 2316.17163, 101.34100,   -0.90000, -7.62000, -20.04000);
    CreateObject(18450, -29.21287, 2251.18701, 121.08775,   -0.90000, -1.50000, -17.64000);
    CreateObject(18450, -351.50629, 2360.31567, 108.56236,   1.96000, -4.48000, -0.36000);
    CreateObject(18450, -431.37790, 2360.92432, 105.44030,   1.96000, 0.00000, -0.36000);
    return true;
}

public OnPlayerRequestClass(playerid, classid)
{
    // M5 class-selection proof oracle: class-proof.ts greps docker logs for
    // these [cls] lines to prove each RPC 43-style PlayerRequestClass arrived.
    printf("[cls] %d class=%d", playerid, classid);

    new direction = ((classid - gPlayerInternalClassID{playerid}) + 1) % 3 - 1;
    gPlayerInternalClassID{playerid} = classid;

    static total_spectate_locations = sizeof(gDerbySpectateLocations);
    gPlayerSpectateLocationIdx{playerid} = (gPlayerSpectateLocationIdx{playerid} + direction) % total_spectate_locations;

    SetPlayerCameraPos
    (
        playerid,
        gDerbySpectateLocations[ gPlayerSpectateLocationIdx{playerid} ][E_DERBY_SPECTATE_CAMERA_POS][0],
        gDerbySpectateLocations[ gPlayerSpectateLocationIdx{playerid} ][E_DERBY_SPECTATE_CAMERA_POS][1],
        gDerbySpectateLocations[ gPlayerSpectateLocationIdx{playerid} ][E_DERBY_SPECTATE_CAMERA_POS][2]
    );
    SetPlayerCameraLookAt
    (
        playerid,
        gDerbySpectateLocations[ gPlayerSpectateLocationIdx{playerid} ][E_DERBY_SPECTATE_CAMER_LOOK_AT][0],
        gDerbySpectateLocations[ gPlayerSpectateLocationIdx{playerid} ][E_DERBY_SPECTATE_CAMER_LOOK_AT][1],
        gDerbySpectateLocations[ gPlayerSpectateLocationIdx{playerid} ][E_DERBY_SPECTATE_CAMER_LOOK_AT][2]
    );
    return true;
}

public OnPlayerConnect(playerid)
{
    gDcFreezeGeneration[playerid]++;
    new
        string[128],
        name[MAX_PLAYER_NAME + 1]
    ;
    GetPlayerName(playerid, name, sizeof(name));

    format(string, sizeof(string), COL_LIGHTGRAY"%s "COL_WHITE"has joined the neverending derby!", name);
    SendClientMessageToAll(COLOR_WHITE, string);
    return true;
}

public OnPlayerDisconnect(playerid, reason)
{
    gDcFreezeGeneration[playerid]++;
    gPmTrace[playerid] = 0;
    gVoActive[playerid] = false;
    gSdActive[playerid] = false;
    ClearVehicleCombatProof(playerid);
    ClearColdProof(playerid);
    gColdProofActive[playerid] = false;
    gFallProof[playerid] = false;
    ClearPlayProof(playerid);
    ClearVehicleProof(playerid);
    ErClearAttachmentProof(playerid);
    ErClearCollision(playerid);
    if(gErAddonActor[playerid] != INVALID_ACTOR_ID) DestroyActor(gErAddonActor[playerid]);
    gErAddonActor[playerid] = INVALID_ACTOR_ID;
    if(gErMaterialGlobal[playerid] != INVALID_OBJECT_ID) DestroyObject(gErMaterialGlobal[playerid]);
    gErMaterialPlayer[playerid] = INVALID_OBJECT_ID;
    gErMaterialBaseline[playerid] = INVALID_OBJECT_ID;
    gErMaterialGlobal[playerid] = INVALID_OBJECT_ID;
    SendDeathMessage(INVALID_PLAYER_ID, playerid, 201);

    gPlayerSpectateLocationIdx{playerid} = 0;
    gPlayerInternalClassID{playerid} = 0;

    // M5-8: per-player label teardown (globals stay for the next prover).
    DeletePlayer3DTextLabel(playerid, gMarkersPlayerLabel[playerid]);
    gMarkersPlayerLabel[playerid] = PlayerText3D:INVALID_3DTEXT_ID;

    DestroyPlayerVehicle(playerid);
    return true;
}

public OnPlayerSpawn(playerid)
{
    gDcFreezeGeneration[playerid]++;
    // M5-10 oracle: the skin the server spawned us with (SetSpawnInfo / forced class selection proofs).
    printf("[spawn] %d skin=%d", playerid, GetPlayerSkin(playerid));
    if(gVoActive[playerid]) printf("[vospawn] player=%d deaths=%d cause=%d killer=%d", playerid, gVoDeaths[playerid], gVoCause[playerid], gVoKiller[playerid]);
    if(gFallProof[playerid])
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        printf("[fallproofspawn] %s player=%d deaths=%d cause=%d killer=%d", name, playerid, gFallProofDeaths[playerid], gFallProofCause[playerid], gFallProofKiller[playerid]);
    }

    // Loop through spawn positions to avoid vehicles being stacked on top of each other
    static
        vehicle_spawn_cycle = 0,
        total_vehicle_spawn_pos = sizeof(gDerbyVehicleSpawnPos)
    ;
    if(vehicle_spawn_cycle++ >= total_vehicle_spawn_pos - 1)
    {
        vehicle_spawn_cycle = 0;
    }
    gPlayerVehicleID[playerid] = AddStaticVehicleEx
    (
        gDerbySpawnVehicleID,
        gDerbyVehicleSpawnPos[vehicle_spawn_cycle][0],
        gDerbyVehicleSpawnPos[vehicle_spawn_cycle][1],
        gDerbyVehicleSpawnPos[vehicle_spawn_cycle][2],
        gDerbyVehicleSpawnPos[vehicle_spawn_cycle][3],
        random(128),
        random(128),
        -1,
        true //enable sirens - wee woo!
    );
    PutPlayerInVehicle(playerid, gPlayerVehicleID[playerid], 0);
    return true;
}

public OnPlayerDeath(playerid, killerid, WEAPON:reason)
{
    gDcFreezeGeneration[playerid]++;
    if(gVoActive[playerid])
    {
        new Float:health, Float:armour;
        GetPlayerHealth(playerid, health);
        GetPlayerArmour(playerid, armour);
        gVoDeaths[playerid]++;
        gVoCause[playerid] = _:reason;
        gVoKiller[playerid] = killerid;
        printf("[vodeath] player=%d killer=%d reason=%d deaths=%d health=%.5f armour=%.5f", playerid, killerid, _:reason, gVoDeaths[playerid], health, armour);
    }
    if(gFallProof[playerid])
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        gFallProofDeaths[playerid]++;
        gFallProofCause[playerid] = _:reason;
        gFallProofKiller[playerid] = killerid;
        printf("[fallproofdeath] %s player=%d killer=%d reason=%d deaths=%d", name, playerid, killerid, _:reason, gFallProofDeaths[playerid]);
    }
    if(gRiderWaterProof[playerid]) printf("[vwaterdeath] %d killer=%d reason=%d", playerid, killerid, _:reason);
    DestroyPlayerVehicle(playerid);
    return true;
}

public OnPlayerStateChange(playerid, PLAYER_STATE:newstate, PLAYER_STATE:oldstate)
{
    if(gVehicleProof[playerid] != INVALID_VEHICLE_ID)
        printf("[vproofstate] %d vehicle=%d from=%d state=%d", playerid, gVehicleProof[playerid], _:oldstate, _:newstate);
    // Put the player back in their vehicle if they decice to exit it.
    // Guarded: /int destroys the vehicle before the on-foot state lands here —
    // PutPlayerInVehicle(INVALID_VEHICLE_ID) must never run.
    if(
        oldstate == PLAYER_STATE_DRIVER && newstate == PLAYER_STATE_ONFOOT &&
        gPlayerVehicleID[playerid] != INVALID_VEHICLE_ID
    ) {
        PutPlayerInVehicle(playerid, gPlayerVehicleID[playerid], 0);
    }
    // M5-10 spectate oracle: open.mp's spectatePlayer sets PLAYER_STATE_SPECTATING
    // server-side; the client's packet 212 stream keeps it there (a stray 207
    // would flip it back to ONFOOT — /mypos prints the state to prove it held).
    if(newstate == PLAYER_STATE_SPECTATING)
    {
        printf("[spec] %d spectating", playerid);
    }
    else if(oldstate == PLAYER_STATE_SPECTATING)
    {
        printf("[spec] %d left spectating state=%d", playerid, _:newstate);
    }
    // M5-10 (S2) passenger-sync oracle: while the client streams packet 211 the
    // state must HOLD at PASSENGER (3); the moment it falls back to 207 the foot
    // handler flips it to ONFOOT (1) — this line is the negative control.
    if(newstate == PLAYER_STATE_PASSENGER)
    {
        printf("[pstate] %d passenger (from %d)", playerid, _:oldstate);
    }
    else if(oldstate == PLAYER_STATE_PASSENGER)
    {
        printf("[pstate] %d passenger -> %d", playerid, _:newstate);
    }
    return true;
}

// M5-10 outgoing-RPC oracles: RPC 115 OnPlayerGiveTakeDamage (client reports),
// RPC 26 / 154 enter/exit announcements (vehicles_impl.hpp handlers).
public OnPlayerTakeDamage(playerid, issuerid, Float:amount, WEAPON:weaponid, bodypart)
{
    printf("[dmg] take %d from %d amount=%.1f weapon=%d bodypart=%d", playerid, issuerid, amount, _:weaponid, bodypart);
    // Melee-only server application: open.mp's Take handler only dispatches this
    // callback and applies no core damage, so the fixture mirrors the victim
    // client's recovered native chain (opensa-main .../weapons/victim-melee.ts
    // nativeDamageOutcome; AccountForPedArmour 0x4AD550 — armour absorbs fully
    // first, float remainder overflows into health; ComputeWillKillPed 0x4B3210
    // — death when remaining health < 1.0). Bullets are NOT applied here:
    // open.mp applies those itself and a second application would corrupt them.
    // 2026-10-31: the club family + katana join fists/knife (slice 5.5). The client already
    // reports every melee Give/Take (the watcher + nativeDamageOutcome are weapon-generic via
    // melee.dat); the fixture just trusts the reported amount, exactly like the 2026-10-28
    // fists/knife slice. Bullets stay server-applied only.
    if(issuerid != INVALID_PLAYER_ID
        && (weaponid == WEAPON_FIST || weaponid == WEAPON_BRASSKNUCKLE || weaponid == WEAPON_KNIFE
            || weaponid == WEAPON_GOLFCLUB || weaponid == WEAPON_NITESTICK || weaponid == WEAPON_BAT
            || weaponid == WEAPON_SHOVEL || weaponid == WEAPON_POOLSTICK || weaponid == WEAPON_KATANA))
    {
        new Float:health, Float:armour;
        GetPlayerHealth(playerid, health);
        GetPlayerArmour(playerid, armour);
        new Float:absorbed = (armour < amount) ? armour : amount;
        new Float:armourLeft = armour - absorbed;
        new Float:remaining = health - (amount - absorbed);
        new bool:died = remaining < 1.0;
        SetPlayerArmour(playerid, armourLeft);
        SetPlayerHealth(playerid, died ? 0.0 : remaining);
        printf("[dmg] melee applied player=%d issuer=%d amount=%.1f weapon=%d armourLeft=%.1f health=%.1f death=%d",
            playerid, issuerid, amount, _:weaponid, armourLeft, died ? 0.0 : remaining, died ? 1 : 0);
    }
    if(gFallProof[playerid])
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        gFallProofHits[playerid]++;
        printf("[fallproofdamage] %s player=%d issuer=%d amount=%.5f weapon=%d bodypart=%d hits=%d", name, playerid, issuerid, amount, _:weaponid, bodypart, gFallProofHits[playerid]);
    }
    return 1;
}

public OnPlayerGiveDamage(playerid, damagedid, Float:amount, WEAPON:weaponid, bodypart)
{
    printf("[dmg] give %d to %d amount=%.1f weapon=%d bodypart=%d", playerid, damagedid, amount, _:weaponid, bodypart);
    return 1;
}

public OnPlayerEnterVehicle(playerid, vehicleid, ispassenger)
{
    printf("[enter] %d vehicle=%d passenger=%d", playerid, vehicleid, ispassenger);
    return 1;
}

// M5-10 (S2) oracle: the client-reported RPC 136 VehicleDeath lands here once
// the car is unoccupied (open.mp vehicles_impl.hpp onTick) — /vkill proof.
public OnVehicleDeath(vehicleid, killerid)
{
    printf("[vdeath] vehicle=%d killer=%d", vehicleid, killerid);
    return 1;
}

public OnPlayerExitVehicle(playerid, vehicleid)
{
    printf("[exit] %d vehicle=%d", playerid, vehicleid);
    return 1;
}

// Independent native callback oracle: log only actual horn bit2 edges.
public OnPlayerKeyStateChange(playerid, KEY:newkeys, KEY:oldkeys)
{
    if(((_:newkeys ^ _:oldkeys) & 2) != 0)
        printf("[hornkey] player=%d new=%d old=%d state=%d vehicle=%d seat=%d",
            playerid, _:newkeys, _:oldkeys, _:GetPlayerState(playerid), GetPlayerVehicleID(playerid), GetPlayerVehicleSeat(playerid));
    return true;
}

public OnPlayerCommandText(playerid, cmdtext[])
{
    printf("[cmd] %s", cmdtext);
    // Bounded moving-passenger oracle: observations come from actual received sync/native getters.
    if(strcmp("/gproof ", cmdtext, true, 8) == 0)
    {
        // Bounded decimal input only: reject malformed/nonfinite spellings before floatstr.
        new inputLength = strlen(cmdtext), bool:hasDigit = false, bool:hasDot = false;
        if(inputLength <= 8 || inputLength > 24) return SendClientMessage(playerid, COLOR_WHITE, "Usage: /gproof <-0.016..0.032>.");
        for(new index = 8; index < inputLength; index++)
        {
            new symbol = cmdtext[index];
            if(index == 8 && (symbol == '+' || symbol == '-')) continue;
            if(symbol >= '0' && symbol <= '9') hasDigit = true;
            else if(symbol == '.' && !hasDot) hasDot = true;
            else return SendClientMessage(playerid, COLOR_WHITE, "Usage: /gproof <-0.016..0.032>.");
        }
        if(!hasDigit) return SendClientMessage(playerid, COLOR_WHITE, "Usage: /gproof <-0.016..0.032>.");
        new Float:requestedGravity = floatstr(cmdtext[8]);
        if(requestedGravity < -0.016 || requestedGravity > 0.032) return SendClientMessage(playerid, COLOR_WHITE, "Usage: /gproof <-0.016..0.032>.");
        SetPlayerGravity(playerid, requestedGravity);
        printf("[gproof] player=%d gravity=%.8f", playerid, GetPlayerGravity(playerid));
    }
    else if(strcmp("/gproofcheck ", cmdtext, true, 13) == 0)
    {
        new inputLength = strlen(cmdtext), tag[32];
        if(inputLength <= 13 || inputLength > 44) return 1;
        for(new index = 13; index < inputLength; index++)
        {
            new symbol = cmdtext[index];
            if(!((symbol >= '0' && symbol <= '9') || (symbol >= 'A' && symbol <= 'Z') || (symbol >= 'a' && symbol <= 'z') || symbol == '_' || symbol == '-')) return 1;
        }
        strmid(tag, cmdtext, 13, inputLength, sizeof(tag));
        new Float:x, Float:y, Float:z, Float:vx, Float:vy, Float:vz, KEY:keys, ud, lr;
        GetPlayerPos(playerid, x, y, z);
        GetPlayerVelocity(playerid, vx, vy, vz);
        GetPlayerKeys(playerid, keys, ud, lr);
        printf("[gproofcheck] player=%d tag=%s gravity=%.8f state=%d interior=%d controllable=%d pos=%.5f,%.5f,%.5f velocity=%.5f,%.5f,%.5f keys=%d ud=%d lr=%d",
            playerid, tag, GetPlayerGravity(playerid), _:GetPlayerState(playerid), GetPlayerInterior(playerid), _:IsPlayerControllable(playerid), x, y, z, vx, vy, vz, _:keys, ud, lr);
    }
    else if(strcmp("/dcfreezehold", cmdtext, true) == 0)
    {
        new generation = ++gDcFreezeGeneration[playerid];
        TogglePlayerControllable(playerid, false);
        SetTimerEx("DcUnfreezeAfterHold", 2000, false, "ii", playerid, generation);
        printf("[dcfreezehold] player=%d generation=%d delay=2000", playerid, generation);
    }
    else if(strcmp("/dcreset", cmdtext, true) == 0)
    {
        new oldVehicle = gVcVehicle[playerid], Float:x, Float:y, Float:z;
        if(oldVehicle == INVALID_VEHICLE_ID) return 1;
        GetVehiclePos(oldVehicle, x, y, z);
        printf("[dcreset-destroy] player=%d vehicle=%d model=%d pos=%.5f,%.5f,%.5f", playerid, oldVehicle, GetVehicleModel(oldVehicle), x, y, z);
        DestroyVehicle(oldVehicle);
        gVcVehicle[playerid] = CreateVehicle(560, 2453.0, -1655.0, 12.9, 0.0, 1, 1, -1);
        GetVehiclePos(gVcVehicle[playerid], x, y, z);
        PutPlayerInVehicle(playerid, gVcVehicle[playerid], 0);
        SetCameraBehindPlayer(playerid);
        printf("[dcreset-create] player=%d old=%d vehicle=%d model=%d pos=%.5f,%.5f,%.5f seat=0", playerid, oldVehicle, gVcVehicle[playerid], GetVehicleModel(gVcVehicle[playerid]), x, y, z);
    }
    else if(strcmp("/isvitals", cmdtext, true) == 0 || strcmp("/isremove", cmdtext, true) == 0)
    {
        new generation = ++gDcFreezeGeneration[playerid], action = strcmp("/isvitals", cmdtext, true) == 0 ? 1 : 2;
        SetTimerEx("IsHiddenAction", 2000, false, "iii", playerid, generation, action);
        printf("[ishidden-arm] player=%d generation=%d action=%d delay=2000", playerid, generation, action);
    }
    else if(strcmp("/dcdestroy", cmdtext, true) == 0)
    {
        new vehicle = gVcVehicle[playerid];
        if(vehicle == INVALID_VEHICLE_ID) return 1;
        printf("[dcdestroy] player=%d vehicle=%d model=%d", playerid, vehicle, GetVehicleModel(vehicle));
        DestroyVehicle(vehicle);
        gVcVehicle[playerid] = INVALID_VEHICLE_ID;
    }
    else if(strcmp("/vpengine ", cmdtext, true, 10) == 0 || strcmp("/vpdoors ", cmdtext, true, 9) == 0 || strcmp("/vplights ", cmdtext, true, 10) == 0)
    {
        new vehicle = gVcVehicle[playerid];
        if(vehicle == INVALID_VEHICLE_ID) return 1;
        new VEHICLE_PARAMS:engine, VEHICLE_PARAMS:lights, VEHICLE_PARAMS:alarm, VEHICLE_PARAMS:doors, VEHICLE_PARAMS:bonnet, VEHICLE_PARAMS:boot, VEHICLE_PARAMS:objective;
        GetVehicleParamsEx(vehicle, engine, lights, alarm, doors, bonnet, boot, objective);
        if(strcmp("/vpengine ", cmdtext, true, 10) == 0) engine = VEHICLE_PARAMS:strval(cmdtext[10]);
        else if(strcmp("/vpdoors ", cmdtext, true, 9) == 0) doors = VEHICLE_PARAMS:strval(cmdtext[9]);
        else
        {
            new requestedLights = strval(cmdtext[10]);
            if(requestedLights < -1 || requestedLights > 1) return 1;
            lights = VEHICLE_PARAMS:requestedLights;
        }
        SetVehicleParamsEx(vehicle, engine, lights, alarm, doors, bonnet, boot, objective);
        VehicleParameterLog(playerid, "setter");
    }
    else if(strcmp("/vpcheck ", cmdtext, true, 9) == 0) VehicleParameterLog(playerid, cmdtext[9]);
    else if(strcmp("/vpnear", cmdtext, true) == 0)
    {
        RemovePlayerFromVehicle(playerid);
        SetPlayerPos(playerid, 2441.2, -1655.0, 13.3);
        SetPlayerFacingAngle(playerid, 270.0);
        SetCameraBehindPlayer(playerid);
        VehicleParameterLog(playerid, "near-driver-door");
    }
    else if(strcmp("/vproad", cmdtext, true) == 0)
    {
        new vehicle = gVcVehicle[playerid], Float:x, Float:y, Float:z, Float:angle;
        if(vehicle == INVALID_VEHICLE_ID) return 1;
        SetVehiclePos(vehicle, 2443.0, -1660.0, 12.9);
        SetVehicleZAngle(vehicle, 90.0);
        GetVehiclePos(vehicle, x, y, z);
        GetVehicleZAngle(vehicle, angle);
        printf("[vproad] player=%d vehicle=%d pos=%.5f,%.5f,%.5f angle=%.5f", playerid, vehicle, x, y, z, angle);
    }
    else if(strcmp("/vpheading", cmdtext, true) == 0)
    {
        if(gVcVehicle[playerid] != INVALID_VEHICLE_ID) SetVehicleZAngle(gVcVehicle[playerid], 180.0);
        VehicleParameterLog(playerid, "clear-road-heading180");
    }
    else if(strcmp("/pmtrace", cmdtext, true) == 0)
    {
        gPmTrace[playerid] = 1;
        gPmDriverUpdates[playerid] = 0;
        gPmPassengerUpdates[playerid] = 0;
        gPmFootUpdates[playerid] = 0;
        PassengerMotionLog(playerid, "trace-start");
    }
    else if(strcmp("/pmcheck ", cmdtext, true, 9) == 0)
    {
        PassengerMotionLog(playerid, cmdtext[9]);
    }
    else if(strcmp("/pmseat ", cmdtext, true, 8) == 0)
    {
        new target = strval(cmdtext[8]), separator = strfind(cmdtext[8], " ");
        if(separator == -1) return 1;
        new seat = strval(cmdtext[9 + separator]);
        if(target >= 0 && target < MAX_PLAYERS && IsPlayerConnected(target) && gVcVehicle[target] != INVALID_VEHICLE_ID)
        {
            if(seat == -1) RemovePlayerFromVehicle(playerid);
            else if(seat >= 0 && seat <= 3) PutPlayerInVehicle(playerid, gVcVehicle[target], seat);
            SetCameraBehindPlayer(playerid);
            printf("[pmseat] player=%d owner=%d vehicle=%d seat=%d", playerid, target, gVcVehicle[target], seat);
        }
    }
    else if(strcmp("/pmreuse", cmdtext, true) == 0)
    {
        new oldVehicle = gVcVehicle[playerid];
        ClearVehicleCombatProof(playerid);
        gVcVehicle[playerid] = CreateVehicle(560, 2443.0, -1655.0, 12.9, 0.0, 1, 1, -1);
        gVcActive[playerid] = true;
        printf("[pmreuse] player=%d old=%d new=%d model=560", playerid, oldVehicle, gVcVehicle[playerid]);
    }
    // Occupant proof uses ordinary native setters, seats and independent death/getter oracles.
    else if(strcmp("/voinit", cmdtext, true) == 0)
    {
        gVoActive[playerid] = true;
        gVoDeaths[playerid] = 0;
        gVoCause[playerid] = 0;
        gVoKiller[playerid] = INVALID_PLAYER_ID;
        SetPlayerHealth(playerid, 100.0);
        SetPlayerArmour(playerid, 50.0);
        printf("[voinit] player=%d", playerid);
    }
    else if(strcmp("/vopass ", cmdtext, true, 8) == 0)
    {
        new target = strval(cmdtext[8]);
        if(target >= 0 && target < MAX_PLAYERS && IsPlayerConnected(target) && gVcVehicle[target] != INVALID_VEHICLE_ID)
        {
            PutPlayerInVehicle(playerid, gVcVehicle[target], 1);
            SetCameraBehindPlayer(playerid);
            printf("[vopass] player=%d owner=%d vehicle=%d seat=1", playerid, target, gVcVehicle[target]);
        }
    }
    else if(strcmp("/vocheck ", cmdtext, true, 9) == 0)
    {
        new Float:health, Float:armour, Float:vehicleHealth, vehicle = GetPlayerVehicleID(playerid);
        if(gVcVehicle[playerid] != INVALID_VEHICLE_ID) vehicle = gVcVehicle[playerid];
        if(vehicle != INVALID_VEHICLE_ID && vehicle != 0) GetVehicleHealth(vehicle, vehicleHealth);
        GetPlayerHealth(playerid, health);
        GetPlayerArmour(playerid, armour);
        printf("[vocheck] player=%d tag=%s state=%d vehicle=%d seat=%d vehicleHealth=%.5f health=%.5f armour=%.5f deaths=%d cause=%d killer=%d", playerid, cmdtext[9], _:GetPlayerState(playerid), vehicle, GetPlayerVehicleSeat(playerid), vehicleHealth, health, armour, gVoDeaths[playerid], gVoCause[playerid], gVoKiller[playerid]);
    }
    else if(strcmp("/voclear", cmdtext, true) == 0)
    {
        gVoActive[playerid] = false;
        ClearVehicleCombatProof(playerid);
    }
    // Bounded native vehicle-combat fixture, independent getters/callbacks only.
    else if(strcmp("/vcsetup", cmdtext, true) == 0 || strcmp("/vcsetupopen", cmdtext, true) == 0 || strcmp("/vcsetupopen480", cmdtext, true) == 0)
    {
        ClearVehicleCombatProof(playerid);
        ClearPlayProof(playerid);
        ClearVehicleProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        SetPlayerHealth(playerid, 100.0);
        SetPlayerArmour(playerid, 0.0);
        SetPlayerPos(playerid, 2450.0, -1655.0, 13.3);
        SetPlayerFacingAngle(playerid, 90.0);
        SetCameraBehindPlayer(playerid);
        new model = 560;
        if(strcmp("/vcsetupopen", cmdtext, true) == 0) model = 424;
        else if(strcmp("/vcsetupopen480", cmdtext, true) == 0) model = 480;
        gVcVehicle[playerid] = CreateVehicle(model, 2443.0, -1655.0, 12.9, 0.0, 1, 1, -1);
        gVcActive[playerid] = true;
        printf("[vcsetup] player=%d vehicle=%d model=%d", playerid, gVcVehicle[playerid], model);
    }
    else if(strcmp("/ocside ", cmdtext, true, 8) == 0)
    {
        new side = strval(cmdtext[8]);
        if(side < 0 || side > 1) return 1;
        new Float:requestedX = side == 0 ? 2436.0 : 2450.0;
        new Float:requestedAngle = side == 0 ? 270.0 : 90.0;
        RemovePlayerFromVehicle(playerid);
        SetPlayerPos(playerid, requestedX, -1655.0, 13.3);
        SetPlayerFacingAngle(playerid, requestedAngle);
        SetCameraBehindPlayer(playerid);
        new Float:x, Float:y, Float:z, Float:angle;
        GetPlayerPos(playerid, x, y, z);
        GetPlayerFacingAngle(playerid, angle);
        printf("[ocside] player=%d side=%d requested=%.5f,-1655.00000,13.30000 pos=%.5f,%.5f,%.5f angle=%.5f", playerid, side, requestedX, x, y, z, angle);
    }
    else if(strcmp("/vcpeer", cmdtext, true) == 0)
    {
        ClearVehicleCombatProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        SetPlayerHealth(playerid, 100.0);
        SetPlayerArmour(playerid, 0.0);
        SetPlayerPos(playerid, 2447.0, -1647.0, 13.3);
        SetCameraBehindPlayer(playerid);
        gVcActive[playerid] = true;
    }
    else if(strcmp("/vcdriver ", cmdtext, true, 10) == 0)
    {
        new target = strval(cmdtext[10]);
        if(target >= 0 && target < MAX_PLAYERS && IsPlayerConnected(target) && gVcVehicle[target] != INVALID_VEHICLE_ID)
        {
            PutPlayerInVehicle(playerid, gVcVehicle[target], 0);
            SetCameraBehindPlayer(playerid);
            gVcActive[playerid] = true;
            printf("[vcdriver] player=%d owner=%d vehicle=%d", playerid, target, gVcVehicle[target]);
        }
    }
    else if(strcmp("/vcblock ", cmdtext, true, 9) == 0)
    {
        gVcBlocked[playerid] = strval(cmdtext[9]) != 0;
        printf("[vcblock] player=%d blocked=%d", playerid, _:gVcBlocked[playerid]);
    }
    else if(strcmp("/vchealth ", cmdtext, true, 10) == 0)
    {
        new Float:health = floatstr(cmdtext[10]);
        if(gVcVehicle[playerid] != INVALID_VEHICLE_ID && health >= 0.0 && health <= 1000.0)
            SetVehicleHealth(gVcVehicle[playerid], health);
        printf("[vchealth] player=%d vehicle=%d health=%.5f", playerid, gVcVehicle[playerid], health);
    }
    else if(strcmp("/vccheck ", cmdtext, true, 9) == 0)
    {
        new Float:health, Float:playerHealth, Float:x, Float:y, Float:z, vehicle = GetPlayerVehicleID(playerid);
        if(gVcVehicle[playerid] != INVALID_VEHICLE_ID) vehicle = gVcVehicle[playerid];
        if(vehicle != INVALID_VEHICLE_ID) { GetVehicleHealth(vehicle, health); GetVehiclePos(vehicle, x, y, z); }
        GetPlayerHealth(playerid, playerHealth);
        printf("[vccheck] player=%d tag=%s state=%d vehicle=%d health=%.5f playerHealth=%.5f pos=%.5f,%.5f,%.5f", playerid, cmdtext[9], _:GetPlayerState(playerid), vehicle, health, playerHealth, x, y, z);
    }
    // Steering/free-aim gate oracle (additive): /sdon makes OnPlayerWeaponShot print [sdshot] with the server view of the bullet.
    else if(strcmp("/sdon", cmdtext, true) == 0)
    {
        gSdActive[playerid] = true;
        printf("[sdon] player=%d", playerid);
    }
    else if(strcmp("/sdoff", cmdtext, true) == 0)
    {
        gSdActive[playerid] = false;
        printf("[sdoff] player=%d", playerid);
    }
    else if(strcmp("/vcclear", cmdtext, true) == 0)
    {
        ClearVehicleCombatProof(playerid);
    }
    // SA-MP playability: native vehicle setters and independent received-state getters.
    else if(strcmp("/playsetup", cmdtext, true) == 0)
    {
        ClearPlayProof(playerid);
        ClearVehicleProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        SetPlayerHealth(playerid, 500.0);
        SetPlayerArmour(playerid, 0.0);
        SetPlayerPos(playerid, 2450.0, -1655.0, 14.2);
        SetPlayerFacingAngle(playerid, 90.0);
        SetCameraBehindPlayer(playerid);
        gPlayBlock[playerid] = CreateVehicle(560, 2443.0, -1655.0, 12.9, 0.0, 1, 1, -1);
        printf("[playsetup] player=%d block=%d model=560", playerid, gPlayBlock[playerid]);
    }
    else if(strcmp("/playwallkeep", cmdtext, true) == 0)
    {
        if(GetPlayerState(playerid) != PLAYER_STATE_ONFOOT) return 1;
        new Float:beforeX, Float:beforeY, Float:beforeZ, Float:afterX, Float:afterY, Float:afterZ;
        GetPlayerPos(playerid, beforeX, beforeY, beforeZ);
        ClearPlayProof(playerid);
        gPlayWall[playerid] = CreateObject(3055, 2447.0, -1655.0, 14.0, 0.0, 0.0, 90.0);
        GetPlayerPos(playerid, afterX, afterY, afterZ);
        printf("[playwallkeep] player=%d object=%d model=3055 state=%d before=%.5f,%.5f,%.5f after=%.5f,%.5f,%.5f", playerid, gPlayWall[playerid], GetPlayerState(playerid), beforeX, beforeY, beforeZ, afterX, afterY, afterZ);
    }
    else if(strcmp("/playwall", cmdtext, true) == 0)
    {
        ClearPlayProof(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerPos(playerid, 2450.0, -1655.0, 13.3);
        SetPlayerFacingAngle(playerid, 90.0);
        SetCameraBehindPlayer(playerid);
        gPlayWall[playerid] = CreateObject(3055, 2447.0, -1655.0, 14.0, 0.0, 0.0, 90.0);
        printf("[playwall] player=%d object=%d model=3055", playerid, gPlayWall[playerid]);
    }
    else if(strcmp("/playpeer", cmdtext, true) == 0)
    {
        ClearPlayProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        SetPlayerPos(playerid, 2447.0, -1647.0, 14.2);
        SetPlayerFacingAngle(playerid, 90.0);
        SetCameraBehindPlayer(playerid);
    }
    else if(strcmp("/playcar", cmdtext, true) == 0)
    {
        RemovePlayerFromVehicle(playerid);
        if(gPlayCar[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gPlayCar[playerid]);
        gPlayCar[playerid] = CreateVehicle(411, 2455.0, -1655.0, 12.95, 90.0, 1, 1, -1);
        PutPlayerInVehicle(playerid, gPlayCar[playerid], 0);
        SetCameraBehindPlayer(playerid);
        printf("[playcar] player=%d car=%d model=411", playerid, gPlayCar[playerid]);
    }
    else if(strcmp("/playmove", cmdtext, true) == 0)
    {
        if(gPlayBlock[playerid] != INVALID_VEHICLE_ID) SetVehiclePos(gPlayBlock[playerid], 2443.0, -1647.0, 12.9);
        printf("[playmove] player=%d block=%d", playerid, gPlayBlock[playerid]);
    }
    else if(strcmp("/playblockclear", cmdtext, true) == 0)
    {
        if(gPlayBlock[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gPlayBlock[playerid]);
        printf("[playblockclear] player=%d block=%d", playerid, gPlayBlock[playerid]);
        gPlayBlock[playerid] = INVALID_VEHICLE_ID;
    }
    else if(strcmp("/playremote", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        for(new target = 0; target < MAX_PLAYERS; target++)
        {
            if(!IsPlayerConnected(target) || gPlayBlock[target] == INVALID_VEHICLE_ID) continue;
            GetPlayerName(target, name, sizeof(name));
            if(strfind(name, "playuser", true) != 0) continue;
            PutPlayerInVehicle(playerid, gPlayBlock[target], 0);
            SetCameraBehindPlayer(playerid);
            printf("[playremote] player=%d target=%d block=%d", playerid, target, gPlayBlock[target]);
            break;
        }
    }
    else if(strcmp("/playblockworld ", cmdtext, true, 16) == 0)
    {
        new world = strval(cmdtext[16]);
        if((world == 0 || world == 1) && gPlayBlock[playerid] != INVALID_VEHICLE_ID) SetVehicleVirtualWorld(gPlayBlock[playerid], world);
        printf("[playblockworld] player=%d world=%d", playerid, world);
    }
    else if(strcmp("/playblockinterior ", cmdtext, true, 19) == 0)
    {
        new interior = strval(cmdtext[19]);
        if((interior == 0 || interior == 1) && gPlayBlock[playerid] != INVALID_VEHICLE_ID) LinkVehicleToInterior(gPlayBlock[playerid], interior);
        printf("[playblockinterior] player=%d interior=%d", playerid, interior);
    }
    else if(strcmp("/playtrace ", cmdtext, true, 11) == 0)
    {
        format(gPlayTraceTag[playerid], 40, "%s", cmdtext[11]);
        gPlayTrace[playerid] = 1;
    }
    else if(strcmp("/playcheck ", cmdtext, true, 11) == 0)
    {
        PlayProofLog(playerid, cmdtext[11]);
        gPlayTrace[playerid] = 0;
    }
    else if(strcmp("/playslots ", cmdtext, true, 11) == 0)
    {
        new WEAPON:weapon, ammo;
        for(new slot = 0; slot < 13; slot++)
        {
            GetPlayerWeaponData(playerid, WEAPON_SLOT:slot, weapon, ammo);
            printf("[playslot] player=%d tag=%s slot=%d weapon=%d ammo=%d", playerid, cmdtext[11], slot, _:weapon, ammo);
        }
    }
    else if(strcmp("/playclear", cmdtext, true) == 0)
    {
        ClearPlayProof(playerid);
    }
    else
    // Native gun-task proof: independently read the actual received aim/foot state.
    if(strcmp("/guntaskcheck ", cmdtext, true, 14) == 0)
    {
        new Float:x, Float:y, Float:z;
        GetPlayerPos(playerid, x, y, z);
        printf("[guntaskcheck] player=%d tag=%s weapon=%d weaponState=%d special=%d camera=%d ammo=%d pos=%.4f,%.4f,%.4f", playerid, cmdtext[14], _:GetPlayerWeapon(playerid), _:GetPlayerWeaponState(playerid), _:GetPlayerSpecialAction(playerid), GetPlayerCameraMode(playerid), GetPlayerAmmo(playerid), x, y, z);
    }
    else
    // Held-weapon proof: bounded native appearance changes and an independent server oracle.
    if(strcmp("/heldskin ", cmdtext, true, 10) == 0)
    {
        new skin = strval(cmdtext[10]);
        if(skin != 0 && skin != 101 && skin != 300) return SendClientMessage(playerid, COLOR_WHITE, "Usage: /heldskin <0|101|300>");
        SetPlayerSkin(playerid, skin);
        printf("[heldskin] player=%d requested=%d actual=%d", playerid, skin, GetPlayerSkin(playerid));
    }
    else if(strcmp("/heldview", cmdtext, true) == 0)
    {
        for(new target = 0; target < MAX_PLAYERS; target++)
        {
            if(!IsPlayerConnected(target)) continue;
            new name[MAX_PLAYER_NAME + 1];
            GetPlayerName(target, name, sizeof(name));
            if(strfind(name, "wskilluser", true) != 0) continue;
            new Float:x, Float:y, Float:z;
            GetPlayerPos(target, x, y, z);
            SetPlayerCameraPos(playerid, x - 2.5, y - 3.0, z + 1.2);
            SetPlayerCameraLookAt(playerid, x, y, z + 0.2);
            printf("[heldview] player=%d target=%d", playerid, target);
            return 1;
        }
        SendClientMessage(playerid, COLOR_WHITE, "Held-weapon proof player is not connected.");
    }
    else if(strcmp("/heldcheck", cmdtext, true) == 0)
    {
        new Float:x, Float:y, Float:z;
        GetPlayerPos(playerid, x, y, z);
        printf("[heldcheck] player=%d skin=%d weapon=%d ammo=%d state=%d pos=%.4f,%.4f,%.4f", playerid, GetPlayerSkin(playerid), _:GetPlayerWeapon(playerid), GetPlayerAmmo(playerid), _:GetPlayerState(playerid), x, y, z);
    }
    else
    // Weapon skill proof: normal native setters and a bounded two-player flat-road fixture.
    if(strcmp("/wskillsetup", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ClearVehicleProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        SetPlayerPos(playerid, strfind(name, "wskillpeer", true) == 0 ? 2443.0 : 2450.0, -1663.0, 14.2);
        SetPlayerFacingAngle(playerid, 90.0);
        SetCameraBehindPlayer(playerid);
        SetPlayerHealth(playerid, 500.0);
        SetPlayerArmour(playerid, 0.0);
        ResetPlayerWeapons(playerid);
        // Native same-slot ownership: the final pistol grant owns slot2.
        GivePlayerWeapon(playerid, WEAPON_DEAGLE, 100);
        GivePlayerWeapon(playerid, WEAPON_COLT45, 100);
        SetPlayerArmedWeapon(playerid, WEAPON_COLT45);
        printf("[wskillsetup] %d %s pistol=%d deagle=%d", playerid, name, GetPlayerSkillLevel(playerid, WEAPONSKILL:0), GetPlayerSkillLevel(playerid, WEAPONSKILL:2));
    }
    else if(strcmp("/wskill ", cmdtext, true, 8) == 0 || strcmp("/wskillpeer ", cmdtext, true, 12) == 0)
    {
        new bool:peer = strcmp("/wskillpeer ", cmdtext, true, 12) == 0;
        new start = peer ? 12 : 8, target = peer ? WeaponSkillPeer() : playerid;
        new separator = strfind(cmdtext, " ", true, start);
        if(target == INVALID_PLAYER_ID || separator == -1) return SendClientMessage(playerid, COLOR_WHITE, "Usage: /wskill <type0-10> <level0-1000>; /wskillpeer updates the connected proof peer.");
        new skill = strval(cmdtext[start]), level = strval(cmdtext[separator + 1]);
        if(skill < 0 || skill > 10 || level < 0 || level > 1000) return SendClientMessage(playerid, COLOR_WHITE, "Weapon skill is outside fixture bounds.");
        SetPlayerSkillLevel(target, WEAPONSKILL:skill, level);
        printf("[wskill] sender=%d player=%d type=%d requested=%d actual=%d", playerid, target, skill, level, GetPlayerSkillLevel(target, WEAPONSKILL:skill));
    }
    else if(strcmp("/wskillcheck", cmdtext, true) == 0)
    {
        new Float:health, Float:armour;
        GetPlayerHealth(playerid, health);
        GetPlayerArmour(playerid, armour);
        printf("[wskillcheck] player=%d pistol=%d deagle=%d weapon=%d ammo=%d state=%d health=%.3f armour=%.3f", playerid, GetPlayerSkillLevel(playerid, WEAPONSKILL:0), GetPlayerSkillLevel(playerid, WEAPONSKILL:2), _:GetPlayerWeapon(playerid), GetPlayerAmmo(playerid), _:GetPlayerState(playerid), health, armour);
    }
    else
    // Cold authored-object destination: creation and placement occur in this same callback.
    if(strcmp("/coldproof a", cmdtext, true) == 0 || strcmp("/coldproof b", cmdtext, true) == 0 || strcmp("/coldproof c", cmdtext, true) == 0 || strcmp("/coldproof d", cmdtext, true) == 0 || strcmp("/coldproof e", cmdtext, true) == 0 || strcmp("/coldproof f", cmdtext, true) == 0 || strcmp("/coldproof empty", cmdtext, true) == 0 || strcmp("/coldproof missing", cmdtext, true) == 0)
    {
        new model = 19379, Float:x = 2510.0, Float:z = 35.0;
        if(strcmp("/coldproof b", cmdtext, true) == 0) { model = 19380; x = 2540.0; z = 42.0; }
        else if(strcmp("/coldproof c", cmdtext, true) == 0) { model = 19381; x = 2570.0; z = 48.0; }
        else if(strcmp("/coldproof d", cmdtext, true) == 0) { model = 19382; x = 2600.0; z = 55.0; }
        else if(strcmp("/coldproof e", cmdtext, true) == 0) { model = 19383; x = 2630.0; z = 60.0; }
        else if(strcmp("/coldproof f", cmdtext, true) == 0) { model = 19384; x = 2660.0; }
        else if(strcmp("/coldproof empty", cmdtext, true) == 0) model = 19836;
        else if(strcmp("/coldproof missing", cmdtext, true) == 0) model = 32766;
        ClearColdProof(playerid);
        ClearVehicleProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        SetPlayerHealth(playerid, 100.0);
        gColdProofSequence[playerid]++;
        gColdProofActive[playerid] = true;
        gColdProofModel[playerid] = model;
        gColdProofUpdates[playerid] = 0;
        // Rotated real wall COL supplies the floor; missing/empty models stay non-solid.
        // wall032 has an authored doorway hole; its rotated lintel is solid at local X+1.2.
        gColdProofFloor[playerid] = CreatePlayerObject(playerid, model, x - (model == 19384 ? 1.2 : 0.0), -1675.0, z, 0.0, model >= 19379 && model <= 19384 ? 90.0 : 0.0, 0.0, 200.0);
        SetPlayerPos(playerid, x, -1675.0, z + 1.208656);
        SetPlayerFacingAngle(playerid, 0.0);
        SetCameraBehindPlayer(playerid);
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        printf("[coldproof] %s seq=%d object=%d model=%d target=%.5f,-1675,%.5f", name, gColdProofSequence[playerid], gColdProofFloor[playerid], model, x, z + 1.208656);
    }
    else if(strcmp("/coldproofcheck", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, Float:health;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        GetPlayerHealth(playerid, health);
        printf("[coldproofcheck] %s seq=%d model=%d object=%d interior=%d state=%d updates=%d pos=%.5f,%.5f,%.5f health=%.3f", name, gColdProofSequence[playerid], gColdProofModel[playerid], gColdProofFloor[playerid], GetPlayerInterior(playerid), _:GetPlayerState(playerid), gColdProofUpdates[playerid], x, y, z, health);
    }
    else if(strcmp("/coldproofclear", cmdtext, true) == 0)
    {
        ClearColdProof(playerid);
    }
    else
    // Exact native floor, real server teleports and independent packet/RPC callbacks.
    if(strcmp("/parafloor", cmdtext, true) == 0)
    {
        if(gParaFloor[playerid] != INVALID_OBJECT_ID) DestroyObject(gParaFloor[playerid]);
        // Same authored rotated wall floor as /coldproof, at the /fallproof 100 column.
        gParaFloor[playerid] = CreateObject(19379, 2536.0, -1692.0, 112.588326, 0.0, 90.0, 0.0, 200.0);
        printf("[parafloor] player=%d object=%d", playerid, gParaFloor[playerid]);
    }
    else if(strcmp("/parashooter", cmdtext, true) == 0)
    {
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        SetPlayerPos(playerid, 2536.0, -1688.0, 113.796982);
        SetPlayerFacingAngle(playerid, 180.0);
        SetCameraBehindPlayer(playerid);
        printf("[parashooter] player=%d", playerid);
    }
    else if(strcmp("/paradrop", cmdtext, true) == 0)
    {
        if(gParaFloor[playerid] != INVALID_OBJECT_ID) DestroyObject(gParaFloor[playerid]);
        gParaFloor[playerid] = INVALID_OBJECT_ID;
        printf("[paradrop] player=%d", playerid);
    }
    else if(strcmp("/fallproof ", cmdtext, true, 11) == 0 || strcmp("/fallproofwater ", cmdtext, true, 16) == 0)
    {
        new bool:water = strcmp("/fallproofwater ", cmdtext, true, 16) == 0;
        new start = water ? 16 : 11;
        new Float:height = floatstr(cmdtext[start]);
        if(height < 0.0 || height > 120.0) return SendClientMessage(playerid, COLOR_WHITE, "Usage: /fallproof <height0-120>; /fallproofwater <height0-120>.");
        ClearVehicleProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        SetPlayerHealth(playerid, 100.0);
        SetPlayerArmour(playerid, 50.0);
        // Native landhub04 Z12.874263 + settled character offset0.922719.
        // The water case uses the existing exterior native water.dat polygon.
        SetPlayerPos(playerid, water ? 2700.0 : 2536.0, water ? -2300.0 : -1692.0, (water ? 0.922719 : 13.796982) + height);
        SetPlayerFacingAngle(playerid, 0.0);
        SetCameraBehindPlayer(playerid);
        gFallProof[playerid] = true;
        gFallProofUpdates[playerid] = 0;
        gFallProofHits[playerid] = 0;
        gFallProofDeaths[playerid] = 0;
        gFallProofCause[playerid] = 0;
        gFallProofKiller[playerid] = INVALID_PLAYER_ID;
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        printf("[fallproof] %s player=%d water=%d height=%.5f health=100 armour=50", name, playerid, _:water, height);
    }
    else if(strcmp("/fallproofcheck", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, Float:health, Float:armour;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        GetPlayerHealth(playerid, health);
        GetPlayerArmour(playerid, armour);
        printf("[fallproofcheck] %s player=%d state=%d updates=%d pos=%.5f,%.5f,%.5f health=%.5f armour=%.5f hits=%d deaths=%d cause=%d killer=%d", name, playerid, _:GetPlayerState(playerid), gFallProofUpdates[playerid], x, y, z, health, armour, gFallProofHits[playerid], gFallProofDeaths[playerid], gFallProofCause[playerid], gFallProofKiller[playerid]);
    }
    else if(strcmp("/fallproofclear", cmdtext, true) == 0)
    {
        gFallProof[playerid] = false;
    }
    else
    // Bounded client-physics proof fixtures: native models and normal seating RPCs only.
    if(strcmp("/vproofbike", cmdtext, true) == 0 || strcmp("/vproofboat", cmdtext, true) == 0 || strcmp("/vproofbicycle", cmdtext, true) == 0 || strcmp("/vprooffall", cmdtext, true) == 0)
    {
        new bool:boat = strcmp("/vproofboat", cmdtext, true) == 0;
        new bool:bicycle = strcmp("/vproofbicycle", cmdtext, true) == 0;
        new bool:fall = strcmp("/vprooffall", cmdtext, true) == 0;
        ClearVehicleProof(playerid);
        gRiderWaterProof[playerid] = true;
        gRiderWaterFootUpdates[playerid] = 0;
        SetPlayerHealth(playerid, 100.0);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        if(boat)
        {
            // Native water.dat quad x2472..2776,y-2376..-2240, z=0. No server buoyancy.
            SetPlayerPos(playerid, 2697.0, -2300.0, 1.5);
            gVehicleProof[playerid] = CreateVehicle(473, 2700.0, -2300.0, 0.7, 0.0, 1, 1, -1);
        }
        else
        {
            // Grove road uses authored map COL. No server suspension or balance.
            SetPlayerPos(playerid, 2447.0, -1663.0, 14.2);
            gVehicleProof[playerid] = CreateVehicle(bicycle ? 481 : 461, 2450.0, -1663.0, 14.2, 90.0, 1, 1, -1);
            // Real native garage shutter COL, crossed after client-controlled acceleration.
            if(fall) gVehicleProofWall[playerid] = CreateObject(3055, 2430.0, -1663.0, 15.0, 0.0, 0.0, 90.0);
        }
        printf("[vproofcreate] %d vehicle=%d model=%d", playerid, gVehicleProof[playerid], boat ? 473 : bicycle ? 481 : 461);
    }
    else if(strcmp("/vproofswim", cmdtext, true) == 0 || strcmp("/vproofshore", cmdtext, true) == 0 || strcmp("/vproofdrown", cmdtext, true) == 0)
    {
        new bool:shore = strcmp("/vproofshore", cmdtext, true) == 0;
        new bool:drown = strcmp("/vproofdrown", cmdtext, true) == 0;
        ClearVehicleProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        SetPlayerHealth(playerid, drown ? 1.0 : 100.0);
        // Santa Maria shore: actual COL rises -2.48m at y-1920 to +2.28m at y-1880.
        SetPlayerPos(playerid, shore ? 500.0 : 2700.0, shore ? -1920.0 : -2300.0, 0.3);
        SetPlayerFacingAngle(playerid, 0.0);
        SetCameraBehindPlayer(playerid);
        gRiderWaterProof[playerid] = true;
        gRiderWaterFootUpdates[playerid] = 0;
        printf("[vwatercreate] %d shore=%d drown=%d", playerid, _:shore, _:drown);
    }
    else if(strcmp("/vproofwatercheck", cmdtext, true) == 0)
    {
        new Float:x, Float:y, Float:z, Float:health;
        GetPlayerPos(playerid, x, y, z);
        GetPlayerHealth(playerid, health);
        printf("[vwatercheck] %d state=%d updates=%d pos=%.5f,%.5f,%.5f health=%.2f", playerid, _:GetPlayerState(playerid), gRiderWaterFootUpdates[playerid], x, y, z, health);
    }
    else if(strcmp("/vproofseat", cmdtext, true) == 0)
    {
        if(gVehicleProof[playerid] == INVALID_VEHICLE_ID) return SendClientMessage(playerid, COLOR_WHITE, "Create /vproofbike or /vproofboat first.");
        PutPlayerInVehicle(playerid, gVehicleProof[playerid], 0);
        SetCameraBehindPlayer(playerid);
        printf("[vproofseat] %d vehicle=%d", playerid, gVehicleProof[playerid]);
    }
    else if(strcmp("/vproofcheck", cmdtext, true) == 0)
    {
        new Float:x, Float:y, Float:z, Float:vx, Float:vy, Float:vz;
        if(gVehicleProof[playerid] == INVALID_VEHICLE_ID) return 1;
        GetVehiclePos(gVehicleProof[playerid], x, y, z);
        GetVehicleVelocity(gVehicleProof[playerid], vx, vy, vz);
        printf("[vproofcheck] %d vehicle=%d model=%d state=%d syncs=%d pos=%.5f,%.5f,%.5f velocity=%.5f,%.5f,%.5f", playerid, gVehicleProof[playerid], GetVehicleModel(gVehicleProof[playerid]), _:GetPlayerState(playerid), gVehicleProofUpdates[playerid], x, y, z, vx, vy, vz);
    }
    else if(strcmp("/vproofclear", cmdtext, true) == 0)
    {
        ClearVehicleProof(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerPos(playerid, 2536.0, -1692.0, 14.2);
        SetCameraBehindPlayer(playerid);
    }
    else if(strcmp("/kill", cmdtext, true, 5) == 0)
    {
        SetPlayerHealth(playerid, -1.0);
    }
    else if(strcmp("/label", cmdtext, true) == 0)
    {
        // M5-8 label proof (checked BEFORE /labelp + /labelh — 6-char prefix):
        // a colored multi-line static label AT the player (200 m draw
        // distance) + a red one 100 m away with a 40 m drawDistance (culling),
        // both GLOBAL labels (RPC 36, global id namespace). Embedded {RRGGBB}
        // runs prove the color grammar. /labelh hides them (RPC 58).
        new
            name[MAX_PLAYER_NAME + 1],
            Float:x, Float:y, Float:z
        ;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        if(gMarkersLabelNear == Text3D:INVALID_3DTEXT_ID)
        {
            gMarkersLabelNear = Create3DTextLabel("{00FF00}MARKERS {FFFFFF}PROOF~n~row two", 0xFFFFFFFF, x, y, z + 1.0, 200.0, -1, false);
        }
        if(gMarkersLabelFar == Text3D:INVALID_3DTEXT_ID)
        {
            gMarkersLabelFar = Create3DTextLabel("FAR LABEL 40M", 0xFF0000FF, x + 100.0, y, z, MARKERS_LABEL_FAR_DRAWDIST, -1, false);
        }
        printf("[label] %s labels at %.1f %.1f %.1f (near 200m + far 40m)", name, x, y, z);
        SendClientMessage(playerid, COLOR_WHITE, "3D labels created: colored near (200 m), far (40 m drawDistance, 100 m away).");
    }
    else if(strcmp("/labelp", cmdtext, true) == 0)
    {
        // Per-player label ATTACHED to the player (RPC 36 per-player namespace
        // + PlayerAttachID; the wire Position rides as the offset).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        DeletePlayer3DTextLabel(playerid, gMarkersPlayerLabel[playerid]);
        gMarkersPlayerLabel[playerid] = CreatePlayer3DTextLabel(playerid, "{FFFF00}riding with me", 0xFFFFFFFF, 0.0, 0.0, 2.0, 50.0, playerid, INVALID_VEHICLE_ID, false);
        printf("[labelp] %s attached a player-label to themselves (offset 0 0 2)", name);
        SendClientMessage(playerid, COLOR_WHITE, "Attached label created (per-player namespace, follows you).");
    }
    else if(strcmp("/labelh", cmdtext, true) == 0)
    {
        // RPC 58 hide oracle (PlayerHideTextLabel carries only the id).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        Delete3DTextLabel(gMarkersLabelNear);
        Delete3DTextLabel(gMarkersLabelFar);
        DeletePlayer3DTextLabel(playerid, gMarkersPlayerLabel[playerid]);
        gMarkersLabelNear = Text3D:INVALID_3DTEXT_ID;
        gMarkersLabelFar = Text3D:INVALID_3DTEXT_ID;
        gMarkersPlayerLabel[playerid] = PlayerText3D:INVALID_3DTEXT_ID;
        printf("[labelh] %s deleted the labels (RPC 58)", name);
        SendClientMessage(playerid, COLOR_WHITE, "Labels deleted (RPC 58).");
    }
    else if(strcmp("/gz", cmdtext, true) == 0)
    {
        // Two zones around the player: green static (x-40..x) + red/blue
        // FLASHING (x..x+40; RPC 121 sets the flash colour, the alternation is
        // client-side). Colours are 0xRRGGBBAA (omp FromRGBA).
        new
            name[MAX_PLAYER_NAME + 1],
            Float:x, Float:y, Float:z
        ;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        for(new i = 0; i < MARKERS_GZ_COUNT; i++)
        {
            if(gMarkersGangZone[i] != INVALID_GANG_ZONE)
            {
                GangZoneDestroy(gMarkersGangZone[i]);
                gMarkersGangZone[i] = INVALID_GANG_ZONE;
            }
        }
        gMarkersGangZone[0] = GangZoneCreate(x - 40.0, y - 40.0, x, y);
        gMarkersGangZone[1] = GangZoneCreate(x, y, x + 40.0, y + 40.0);
        GangZoneShowForPlayer(playerid, gMarkersGangZone[0], 0x00FF00AA);
        GangZoneShowForPlayer(playerid, gMarkersGangZone[1], 0xFF0000AA);
        GangZoneFlashForPlayer(playerid, gMarkersGangZone[1], 0x0000FFAA);
        printf("[gz] %s two zones around %.1f %.1f (green static, red flashing blue)", name, x, y);
        SendClientMessage(playerid, COLOR_WHITE, "Gang zones shown: green static (SW), red flashing blue (NE).");
    }
    else if(strcmp("/gzh", cmdtext, true) == 0)
    {
        // RPC 120 hide oracle.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        for(new i = 0; i < MARKERS_GZ_COUNT; i++)
        {
            if(gMarkersGangZone[i] != INVALID_GANG_ZONE)
            {
                GangZoneHideForPlayer(playerid, gMarkersGangZone[i]);
            }
        }
        printf("[gzh] %s hid the gang zones (RPC 120)", name);
        SendClientMessage(playerid, COLOR_WHITE, "Gang zones hidden (RPC 120).");
    }
    else if(strcmp("/cp", cmdtext, true) == 0)
    {
        // RPC 107 — the SIZE param is the RADIUS (omp checkpoint.hpp sends
        // getRadius()). Entry detection is SERVER-side: walk in and
        // [cpenter] fires below without any client report.
        new
            name[MAX_PLAYER_NAME + 1],
            Float:x, Float:y, Float:z
        ;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetPlayerCheckpoint(playerid, x + 8.0, y, z, MARKERS_CP_RADIUS);
        printf("[cp] %s checkpoint radius=%.1f at %.1f %.1f %.1f (+8m east)", name, MARKERS_CP_RADIUS, x + 8.0, y, z);
        SendClientMessage(playerid, COLOR_WHITE, "Checkpoint set 8 m east (walk in — OnPlayerEnterCheckpoint is server-polled).");
    }
    else if(strcmp("/racecp", cmdtext, true) == 0)
    {
        // RPC 38 (type 0 ground-normal, next position +20 m east, radius 6).
        new
            name[MAX_PLAYER_NAME + 1],
            Float:x, Float:y, Float:z
        ;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetPlayerRaceCheckpoint(playerid, CP_TYPE_GROUND_NORMAL, x + 8.0, y, z, x + 20.0, y, z, MARKERS_RACECP_RADIUS);
        printf("[racecp] %s race checkpoint type=0 radius=%.1f at %.1f %.1f %.1f", name, MARKERS_RACECP_RADIUS, x + 8.0, y, z);
        SendClientMessage(playerid, COLOR_WHITE, "Race checkpoint set 8 m east (type 0, next +20 m).");
    }
    else if(strcmp("/cpoff", cmdtext, true) == 0)
    {
        // RPC 37 + 39 hide oracle.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        DisablePlayerCheckpoint(playerid);
        DisablePlayerRaceCheckpoint(playerid);
        printf("[cpoff] %s disabled checkpoints (RPC 37 + 39)", name);
        SendClientMessage(playerid, COLOR_WHITE, "Checkpoints disabled (RPC 37 + 39).");
    }
    else if(strcmp("/icon", cmdtext, true) == 0)
    {
        // RPC 56 SetPlayerMapIcon — type 12 marker, style 0 (MAPICON_LOCAL).
        new
            name[MAX_PLAYER_NAME + 1],
            Float:x, Float:y, Float:z
        ;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetPlayerMapIcon(playerid, MARKERS_ICON_ID, x + 10.0, y, z, 12, 0xFF0000FF, MAPICON_LOCAL);
        printf("[icon] %s map icon id=%d type=12 at %.1f %.1f %.1f", name, MARKERS_ICON_ID, x + 10.0, y, z);
        SendClientMessage(playerid, COLOR_WHITE, "Map icon set 10 m east on the radar.");
    }
    else if(strcmp("/iconh", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        RemovePlayerMapIcon(playerid, MARKERS_ICON_ID);
        printf("[iconh] %s removed map icon id=%d (RPC 144)", name, MARKERS_ICON_ID);
        SendClientMessage(playerid, COLOR_WHITE, "Map icon removed from the radar.");
    }
    else if(strcmp("/vitals ", cmdtext, true, 8) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], separator = strfind(cmdtext, " ", true, 8);
        if(separator == -1)
        {
            SendClientMessage(playerid, COLOR_WHITE, "Usage: /vitals <health> <armour>");
            return 1;
        }
        new Float:health = floatstr(cmdtext[8]), Float:armour = floatstr(cmdtext[separator + 1]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerHealth(playerid, health);
        SetPlayerArmour(playerid, armour);
        printf("[rpc] vitals %s health=%.1f armour=%.1f", name, health, armour);
        SendClientMessage(playerid, COLOR_WHITE, "Health and armour set (RPC 14 + 66).");
    }
    else if(strcmp("/erwep ", cmdtext, true, 7) == 0)
    {
        // /erwep <w> <ammo> — GivePlayerWeapon -> RPC 22 {Weapon u8, Ammo u16} so the
        // shotgun pellet proof can arm a real browser player with 25/26/27.
        new name[MAX_PLAYER_NAME + 1], w = strval(cmdtext[7]), sep = strfind(cmdtext, " ", true, 7), n = 0;
        if(sep != -1) n = strval(cmdtext[sep + 1]);
        GetPlayerName(playerid, name, sizeof(name));
        GivePlayerWeapon(playerid, WEAPON:w, n);
        printf("[rpc] erwep %s weapon=%d ammo=%d", name, w, n);
        SendClientMessage(playerid, COLOR_WHITE, "Weapon granted (RPC 22).");
    }
    else if(strcmp("/trailer", cmdtext, true) == 0)
    {
        // M5-9 trailer proof: a cab + farm trailer spawned a few metres BESIDE
        // the player (their own street z — /pickups style) and LINKED server
        // side (RPC 148 to streamers). NO PutPlayerInVehicle: open.mp's
        // Vehicle::putPlayer calls player.setPosition(vehicle pos) whenever the
        // player carries a STALE server-side vehicle ref (ours, from the
        // spawn-time derby seating — foot sync flips the state but never
        // clears it), and the derby's own driver->on-foot re-seat then fights
        // back — teleport ping-pong to the arena. Walk to the cab and press
        // ENTER instead; the driver's 200 TrailerID + packet 210 own the
        // trailer's stream once driving.
        new
            name[MAX_PLAYER_NAME + 1],
            Float:x, Float:y, Float:z
        ;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        new cab = CreateVehicle(405, x - 6.0, y, z + 0.5, 90.0, -1, -1, -1);
        new trailerid = CreateVehicle(435, x - 14.0, y, z + 0.5, 90.0, -1, -1, -1);
        AttachTrailerToVehicle(trailerid, cab);
        printf("[trailer] %s cab=%d trailer=%d linked beside %.1f %.1f %.1f", name, cab, trailerid, x, y, z);
        SendClientMessage(playerid, COLOR_WHITE, "Cab + trailer spawned and linked beside you; walk over and press ENTER to drive.");
    }
    else if(strcmp("/dbseat", cmdtext, true) == 0)
    {
        // M5-9 drive-by proof: force the player into their derby car's
        // passenger seat (RPC 70) — aim (203) + fire (206) flow while seated;
        // the server has no passenger gate on bullet sync.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gPlayerVehicleID[playerid] != INVALID_VEHICLE_ID)
        {
            PutPlayerInVehicle(playerid, gPlayerVehicleID[playerid], 1);
            printf("[dbseat] %s seated passenger in vehicle %d", name, gPlayerVehicleID[playerid]);
            SendClientMessage(playerid, COLOR_WHITE, "Seated as passenger — aim + fire to drive-by.");
        }
        else
        {
            printf("[dbseat] %s has no derby car", name);
            SendClientMessage(playerid, COLOR_WHITE, "No derby car to seat into.");
        }
    }
    else if(strcmp("/carpos", cmdtext, true, 7) == 0)
    {
        // M5-9 unoccupied-sync oracle: prints the SERVER's authoritative
        // vehicle position — if a client's packet 209 stream is accepted, this
        // moves with it (updateFromUnoccupied writes pos on accept).
        new
            Float:x, Float:y, Float:z,
            id = strval(cmdtext[8])
        ;
        if(GetVehiclePos(id, x, y, z))
        {
            printf("[carpos] %d at %.1f %.1f %.1f", id, x, y, z);
        }
        else
        {
            printf("[carpos] %d invalid", id);
        }
    }
    else if(strcmp("/sa", cmdtext, true, 3) == 0)
    {
        // M5-9 special action: /sa <id> — RPC 88 to us; our client's foot sync
        // SpecialAction byte relays it to everyone else. 10 = hands-up.
        new
            name[MAX_PLAYER_NAME + 1],
            action = strval(cmdtext[4])
        ;
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerSpecialAction(playerid, SPECIAL_ACTION:action);
        printf("[sa] %s action=%d", name, action);
        SendClientMessage(playerid, COLOR_WHITE, "Special action set (RPC 88 + foot-sync relay).");
    }
    else if(strcmp("/cproof chat", cmdtext, true) == 0)
    {
        SendClientMessageToAll(0x336699FF, "[cproof-chat] base {Ab12Ef}pink {00FF00}<b>&~r~ {12345678} {GG0000}");
        SendClientMessageToAll(0x336699FF, "[cproof-plain] next");
        printf("[cproof-chat] player=%d count=2", playerid);
    }
    else if(strcmp("/cproof 0", cmdtext, true) == 0 || strcmp("/cproof 1", cmdtext, true) == 0
        || strcmp("/cproof 2", cmdtext, true) == 0 || strcmp("/cproof 3", cmdtext, true) == 0
        || strcmp("/cproof 4", cmdtext, true) == 0 || strcmp("/cproof 5", cmdtext, true) == 0)
    {
        // All accepted commands end in one already-validated digit at index8. No generic numeric parsing.
        new style = strval(cmdtext[8]), body[256];
        if(style == 2) format(body, sizeof(body), "%s", "{FF0000}DM\tArena\n{00FF00}Race\tTrack {12345678}");
        else if(style >= 4) format(body, sizeof(body), "%s", "{112233}Name\tPrice\n{FF0000}MP5\t{00FF00}$500\nPistol {12345678}\t$100");
        else format(body, sizeof(body), "%s", "plain {00FF00}green\n\tstill green {12345678}\n{FF0000}<b>&~r~ {GG0000}");
        ShowPlayerDialog(playerid, 9800 + style, DIALOG_STYLE:style, "{FF0000}cproof-caption", body, "{0000FF}cp-accept", "{ABCDEF}cp-cancel");
        printf("[cproof-show] player=%d style=%d id=%d", playerid, style, 9800 + style);
    }
    else if(strcmp("/rproof2", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9810, DIALOG_STYLE:2, "Trailing rows", "{FF0000}Alpha\t1\n{00FF00}Bravo\t2\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9810, 2);
    }
    else if(strcmp("/rproof4", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9811, DIALOG_STYLE:4, "Trailing rows", "{FF0000}Alpha\t1\n{00FF00}Bravo\t2\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9811, 4);
    }
    else if(strcmp("/rproof5", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9812, DIALOG_STYLE:5, "Trailing rows", "Name\tPrice\n{FF0000}Alpha\t1\n{00FF00}Bravo\t2\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9812, 5);
    }
    else if(strcmp("/rblank2", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9813, DIALOG_STYLE:2, "Trailing rows", "\nAlpha\t1\n\nBravo\t2\n\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9813, 2);
    }
    else if(strcmp("/rblank4", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9814, DIALOG_STYLE:4, "Trailing rows", "\nAlpha\t1\n\nBravo\t2\n\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9814, 4);
    }
    else if(strcmp("/rblank5", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9815, DIALOG_STYLE:5, "Trailing rows", "Name\tPrice\n\nAlpha\t1\n\nBravo\t2\n\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9815, 5);
    }
    else if(strcmp("/ronly2", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9816, DIALOG_STYLE:2, "Trailing rows", "\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9816, 2);
    }
    else if(strcmp("/ronly4", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, 9817, DIALOG_STYLE:4, "Trailing rows", "\n", "cp-accept", "cp-cancel");
        printf("[rproof-show] player=%d id=%d style=%d", playerid, 9817, 4);
    }
    else if(strcmp("/dlgi", cmdtext, true) == 0)
    {
        // Checked BEFORE /dlg: its full-compare only matches the exact command.
        ShowPlayerDialog(playerid, DIALOG_PROOF_INPUT, DIALOG_STYLE_INPUT, "Proof input", "Type your answer:", "Send", "Cancel");
    }
    else if(strcmp("/dlg", cmdtext, true) == 0)
    {
        ShowPlayerDialog(playerid, DIALOG_PROOF_LIST, DIALOG_STYLE_LIST, "Proof picker", "Alpha\nBravo\nCharlie", "Pick", "Close");
    }
    else if(strcmp("/cashcheck", cmdtext, true) == 0)
    {
        // M5 money proof: prints the SERVER's view of our money — after /cash the
        // client pushes packet 205 PlayerStatsSync on every change, and the server
        // overwrites its total with ours (player_pool.hpp PlayerStatsSyncHandler),
        // so this must always match the client's session.money().
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        printf("[cashcheck] %s server-money=%d", name, GetPlayerMoney(playerid));
        SendClientMessage(playerid, COLOR_WHITE, "Your money has been logged server-side.");
    }
    else if(strcmp("/cashr", cmdtext, true) == 0)
    {
        // Money proof: reset to zero (RPC 20 to the client).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ResetPlayerMoney(playerid);
        printf("[cashr] %s money reset (server-money=%d)", name, GetPlayerMoney(playerid));
    }
    else if(strcmp("/cash", cmdtext, true, 5) == 0)
    {
        // Checked AFTER /cashcheck and /cashr: its 5-char prefix matches both.
        // /cash <amount> — GivePlayerMoney with the parsed delta (negative works).
        new
            name[MAX_PLAYER_NAME + 1],
            amount = strval(cmdtext[6])
        ;
        GetPlayerName(playerid, name, sizeof(name));
        GivePlayerMoney(playerid, amount);
        printf("[cash] %s now has %d (delta %d)", name, GetPlayerMoney(playerid), amount);
    }
    else if(strcmp("/weather", cmdtext, true, 8) == 0)
    {
        // M5 world proof: /weather <0-45> — SetWeather broadcasts RPC 152
        // SetPlayerWeather {WeatherID u8} to everyone (core_impl.hpp setWeather);
        // ids 0-22 are the SA weather types, 23-45 extra-colour variants.
        new
            name[MAX_PLAYER_NAME + 1],
            id = strval(cmdtext[9])
        ;
        GetPlayerName(playerid, name, sizeof(name));
        SetWeather(id);
        printf("[weather] %s set weather %d", name, id);
        SendClientMessage(playerid, COLOR_WHITE, "Server weather set (RPC 152).");
    }
    else if(strcmp("/wtime", cmdtext, true, 6) == 0)
    {
        // M5 world proof: /wtime <0-23> — SetWorldTime wraps mod 24 and
        // broadcasts RPC 94 SetPlayerWorldTime {Time u8 HOURS}.
        new
            name[MAX_PLAYER_NAME + 1],
            hour = strval(cmdtext[7])
        ;
        GetPlayerName(playerid, name, sizeof(name));
        SetWorldTime(hour);
        printf("[wtime] %s set world time %d", name, hour);
        SendClientMessage(playerid, COLOR_WHITE, "Server world time set (RPC 94).");
    }
    else if(strcmp("/int", cmdtext, true, 4) == 0)
    {
        // M5 interior proof: leave the derby car for good (RPC 71 + the
        // vehicle's stream-out; the re-seat below is guarded), then a Ganton
        // teleport (RPC 12 — the OpenSA app's own spawn street) into interior
        // <id> (RPC 156; default 0). The proof drives /int 5 then /int 0: two
        // REAL interior changes (the session starts at 0, so 0 -> 0 would be a
        // no-op with no event). Interior GEOMETRY stays out of scope by
        // design: the packed asset build excludes interiors; only the RPC
        // flow is proven here.
        new
            name[MAX_PLAYER_NAME + 1],
            arg[8],
            interior
        ;
        strmid(arg, cmdtext, 5, strlen(cmdtext), sizeof(arg)); // "" when bare /int
        interior = strval(arg);
        GetPlayerName(playerid, name, sizeof(name));
        if(gPlayerVehicleID[playerid] != INVALID_VEHICLE_ID)
        {
            RemovePlayerFromVehicle(playerid); // RPC 71 to the client
            DestroyPlayerVehicle(playerid);    // no car to be re-seated into
        }
        SetPlayerInterior(playerid, interior); // RPC 156 {Interior u8}
        SetPlayerPos(playerid, 2495.0, -1675.0, 13.4); // RPC 12 {Pos vec3}
        printf("[int] %s interior=%d pos=2495.0 -1675.0 13.4", name, interior);
        SendClientMessage(playerid, COLOR_WHITE, "Ganton teleport with an interior change (RPC 156 + 12).");
    }
    else if(strcmp("/pickups", cmdtext, true) == 0)
    {
        // M5 pickup proof: classic SA pickup models (gta-reversed eModelID.h —
        // 1240 health heart, 1242 body armour, 1212 money, 348 desert eagle),
        // spawned AT the player with small offsets so walking onto them is
        // trivial. Type 2: disappears on pickup, respawns ~30 s later (the
        // server owns destroy/respawn; the client sees RPC 63 then a new 95).
        new
            Float:x, Float:y, Float:z,
            name[MAX_PLAYER_NAME + 1]
        ;
        GetPlayerPos(playerid, x, y, z);
        GetPlayerName(playerid, name, sizeof(name));
        gProofPickupID[0] = CreatePickup(gProofPickupModel[0], 2, x + 1.5, y, z);
        gProofPickupID[1] = CreatePickup(gProofPickupModel[1], 2, x, y + 1.5, z);
        gProofPickupID[2] = CreatePickup(gProofPickupModel[2], 2, x - 1.5, y, z);
        gProofPickupID[3] = CreatePickup(gProofPickupModel[3], 2, x, y - 1.5, z);
        printf("[pickups] %s spawned 4 proof pickups at %.2f %.2f %.2f", name, x, y, z);
        SendClientMessage(playerid, COLOR_WHITE, "Proof pickups spawned around you: health, armour, money, deagle.");
    }
    else if(strcmp("/tds", cmdtext, true) == 0)
    {
        // RPC 105 PlayerTextDrawSetString, checked BEFORE /td (its 3-char
        // prefix matches). Formatted varargs are an omp extension of the native.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofTextDraw[0] != Text:INVALID_TEXT_DRAW)
        {
            gProofTextDrawChanges++;
            TextDrawSetString(gProofTextDraw[0], "CHANGED %d", gProofTextDrawChanges);
            printf("[tds] %s re-stringed textdraw 0 to 'CHANGED %d' (id %d)", name, gProofTextDrawChanges, _:gProofTextDraw[0]);
            SendClientMessage(playerid, COLOR_WHITE, "Textdraw string changed (RPC 105).");
        }
        else
        {
            SendClientMessage(playerid, COLOR_WHITE, "Show it first: /td");
        }
    }
    else if(strcmp("/tdh", cmdtext, true) == 0)
    {
        // RPC 135 PlayerHideTextDraw per player, both proof draws.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        for(new i = 0; i < TEXTDRAW_PROOF_COUNT; i++)
        {
            if(gProofTextDraw[i] != Text:INVALID_TEXT_DRAW)
            {
                TextDrawHideForPlayer(playerid, gProofTextDraw[i]);
            }
        }
        printf("[tdh] %s hid the proof textdraws", name);
        SendClientMessage(playerid, COLOR_WHITE, "Proof textdraws hidden (RPC 135).");
    }
    else if(strcmp("/td2", cmdtext, true) == 0)
    {
        // Box + multi-line list style (font 1). Property setters on a shown
        // textdraw need a re-show, so everything is set before the first show.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofTextDraw[1] == Text:INVALID_TEXT_DRAW)
        {
            gProofTextDraw[1] = TextDrawCreate(320.0, 200.0, "PROOF LIST~n~LINE ONE~n~LINE TWO");
            TextDrawFont(gProofTextDraw[1], TEXT_DRAW_FONT_1);
            TextDrawLetterSize(gProofTextDraw[1], 0.5, 1.5);
            TextDrawColour(gProofTextDraw[1], 0xFFFFFFFF);         // white (0xRRGGBBAA)
            TextDrawAlignment(gProofTextDraw[1], TEXT_DRAW_ALIGN_CENTER);
            TextDrawUseBox(gProofTextDraw[1], true);
            TextDrawTextSize(gProofTextDraw[1], 150.0, 0.0);      // box width; height follows the lines
            TextDrawBoxColour(gProofTextDraw[1], 0x00000080);      // 50% black
            TextDrawSetShadow(gProofTextDraw[1], 0);
            TextDrawSetOutline(gProofTextDraw[1], 1);
            TextDrawBackgroundColour(gProofTextDraw[1], 0x000000FF);
            TextDrawSetProportional(gProofTextDraw[1], true);
        }
        TextDrawShowForPlayer(playerid, gProofTextDraw[1]);
        printf("[td2] %s showed box textdraw 1 (id %d)", name, _:gProofTextDraw[1]);
        SendClientMessage(playerid, COLOR_WHITE, "Box textdraw shown (RPC 134, font 1 + UseBox).");
    }
    else if(strcmp("/td", cmdtext, true, 3) == 0)
    {
        // Checked AFTER /tds /tdh /td2 (all share its 3-char prefix).
        // HUD-corner label: font 2, red, right-aligned at the top-right.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofTextDraw[0] == Text:INVALID_TEXT_DRAW)
        {
            gProofTextDraw[0] = TextDrawCreate(500.0, 150.0, "DERBY PROOF");
            TextDrawFont(gProofTextDraw[0], TEXT_DRAW_FONT_2);
            TextDrawLetterSize(gProofTextDraw[0], 0.5, 1.0);
            TextDrawColour(gProofTextDraw[0], 0xFF0000FF);         // red (0xRRGGBBAA)
            TextDrawAlignment(gProofTextDraw[0], TEXT_DRAW_ALIGN_RIGHT);
            TextDrawSetShadow(gProofTextDraw[0], 0);
            TextDrawSetOutline(gProofTextDraw[0], 1);
            TextDrawBackgroundColour(gProofTextDraw[0], 0x000000FF);
            TextDrawSetProportional(gProofTextDraw[0], true);
        }
        // /tds mutates the SHARED global textdraw's string + counter (open.mp setText is
        // permanent), so reset both before every show — later proof runs must see the
        // original text and get deterministic "CHANGED 1" strings from their own /tds.
        TextDrawSetString(gProofTextDraw[0], "DERBY PROOF");
        gProofTextDrawChanges = 0;
        TextDrawShowForPlayer(playerid, gProofTextDraw[0]);
        printf("[td] %s showed corner textdraw 0 'DERBY PROOF' (id %d)", name, _:gProofTextDraw[0]);
        SendClientMessage(playerid, COLOR_WHITE, "Corner textdraw shown (RPC 134, font 2 red).");
    }
    // ------------------------------------------------------------------
    // M5-10 (session half A) proof commands — every one prints an [rpc] oracle
    // line (rpc-proof-a.ts greps docker logs). Exact-match commands come before
    // the prefix-matched ones that share their prefix (/animclear before /anim,
    // /streamoff before /stream, /specoff before /spec, /drunkcheck before /drunk).
    // ------------------------------------------------------------------
    else if(strcmp("/gt", cmdtext, true, 3) == 0)
    {
        // /gt <style> — GameTextForPlayer -> RPC 73 {Style u32, Time u32, Text dynstr32}.
        new name[MAX_PLAYER_NAME + 1], style = strval(cmdtext[4]);
        GetPlayerName(playerid, name, sizeof(name));
        GameTextForPlayer(playerid, "~r~RPC~w~ PROOF", 3000, style);
        printf("[rpc] gt %s style=%d time=3000", name, style);
    }
    else if(strcmp("/snd", cmdtext, true, 4) == 0)
    {
        // /snd <id> — PlayerPlaySound -> RPC 16 {SoundID u32, Position vec3 (0 = non-positional)}.
        new name[MAX_PLAYER_NAME + 1], id = strval(cmdtext[5]);
        GetPlayerName(playerid, name, sizeof(name));
        PlayerPlaySound(playerid, id, 0.0, 0.0, 0.0);
        printf("[rpc] snd %s id=%d", name, id);
    }
    else if(strcmp("/caminterp", cmdtext, true) == 0)
    {
        // InterpolateCameraPos + InterpolateCameraLookAt -> two RPC 82 (PosSet true / false).
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        InterpolateCameraPos(playerid, x, y, z + 10.0, x + 20.0, y, z + 10.0, 2000, CAMERA_MOVE);
        InterpolateCameraLookAt(playerid, x, y, z, x + 20.0, y, z, 2000, CAMERA_MOVE);
        printf("[rpc] caminterp %s from %.1f %.1f %.1f over 2000ms", name, x, y, z + 10.0);
    }
    else if(strcmp("/camoff", cmdtext, true) == 0)
    {
        // SetCameraBehindPlayer -> RPC 162 (empty).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        SetCameraBehindPlayer(playerid);
        printf("[rpc] camoff %s", name);
    }
    else if(strcmp("/cam", cmdtext, true) == 0)
    {
        // SetPlayerCameraPos + SetPlayerCameraLookAt -> RPC 157 {Pos} + 158 {Pos, CutType}.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetPlayerCameraPos(playerid, x, y, z + 10.0);
        SetPlayerCameraLookAt(playerid, x, y, z, CAMERA_CUT);
        printf("[rpc] cam %s pos %.1f %.1f %.1f lookat %.1f %.1f %.1f", name, x, y, z + 10.0, x, y, z);
    }
    else if(strcmp("/freeze", cmdtext, true) == 0)
    {
        gDcFreezeGeneration[playerid]++;
        // TogglePlayerControllable(false) -> RPC 15 {Enable u8 0}.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        TogglePlayerControllable(playerid, false);
        printf("[rpc] freeze %s", name);
    }
    else if(strcmp("/unfreeze", cmdtext, true) == 0)
    {
        gDcFreezeGeneration[playerid]++;
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        TogglePlayerControllable(playerid, true);
        printf("[rpc] unfreeze %s", name);
    }
    else if(strcmp("/face", cmdtext, true, 5) == 0)
    {
        // /face <deg> — SetPlayerFacingAngle -> RPC 19 {Angle f32 DEGREES}.
        new name[MAX_PLAYER_NAME + 1], Float:deg = floatstr(cmdtext[6]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerFacingAngle(playerid, deg);
        printf("[rpc] face %s angle=%.1f", name, deg);
    }
    else if(strcmp("/vel", cmdtext, true) == 0)
    {
        // SetPlayerVelocity -> RPC 90 {Velocity vec3} (a small hop).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerVelocity(playerid, 0.0, 0.0, 0.5);
        printf("[rpc] vel %s 0.0 0.0 0.5", name);
    }
    else if(strcmp("/ammo", cmdtext, true, 5) == 0)
    {
        // /ammo <w> <n> — SetPlayerAmmo -> RPC 145 {Weapon u8, Ammo u16}.
        new name[MAX_PLAYER_NAME + 1], w = strval(cmdtext[6]), sep = strfind(cmdtext, " ", true, 6), n = 0;
        if(sep != -1) n = strval(cmdtext[sep + 1]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerAmmo(playerid, WEAPON:w, n);
        printf("[rpc] ammo %s weapon=%d ammo=%d", name, w, n);
    }
    else if(strcmp("/armed", cmdtext, true, 6) == 0)
    {
        // /armed <w> — SetPlayerArmedWeapon -> RPC 67 {Weapon u32} (sent whenever weapons are allowed).
        new name[MAX_PLAYER_NAME + 1], w = strval(cmdtext[7]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerArmedWeapon(playerid, WEAPON:w);
        printf("[rpc] armed %s weapon=%d", name, w);
    }
    else if(strcmp("/angle", cmdtext, true) == 0)
    {
        // The raw-quaternion convention oracle: the server's view of our heading
        // (player.rot_ from our 207, GTAQuat::ToEuler) and the driven car's.
        new name[MAX_PLAYER_NAME + 1], Float:facing, Float:vang = 0.0, veh = GetPlayerVehicleID(playerid);
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerFacingAngle(playerid, facing);
        if(veh != 0) GetVehicleZAngle(veh, vang);
        printf("[angle] %s facing=%.1f vehicle=%.1f", name, facing, vang);
    }
    else if(strcmp("/resetw", cmdtext, true) == 0)
    {
        // ResetPlayerWeapons -> RPC 21 (empty).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ResetPlayerWeapons(playerid);
        printf("[rpc] resetw %s", name);
    }
    else if(strcmp("/wanted", cmdtext, true, 7) == 0)
    {
        // /wanted <n> — SetPlayerWantedLevel -> RPC 133 {Level u8}.
        new name[MAX_PLAYER_NAME + 1], n = strval(cmdtext[8]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerWantedLevel(playerid, n);
        printf("[rpc] wanted %s level=%d", name, n);
    }
    else if(strcmp("/drunkcheck", cmdtext, true) == 0)
    {
        // The server's drunkLevel_ view: the client's packet 205 overwrites it
        // (PlayerStatsSyncHandler) — a 205 carrying 0 after /drunk would reset it.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        printf("[drunkcheck] %s server-drunk=%d", name, GetPlayerDrunkLevel(playerid));
    }
    else if(strcmp("/drunk", cmdtext, true, 6) == 0)
    {
        // /drunk <n> — SetPlayerDrunkLevel -> RPC 35 {Level i32}.
        new name[MAX_PLAYER_NAME + 1], n = strval(cmdtext[7]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerDrunkLevel(playerid, n);
        printf("[rpc] drunk %s level=%d", name, n);
    }
    else if(strcmp("/team", cmdtext, true, 5) == 0)
    {
        // /team <n> — SetPlayerTeam -> RPC 69 {PlayerID u16, Team u8} to streamers INCLUDING us.
        new name[MAX_PLAYER_NAME + 1], n = strval(cmdtext[6]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerTeam(playerid, n);
        printf("[rpc] team %s team=%d", name, n);
    }
    else if(strcmp("/rename", cmdtext, true, 7) == 0)
    {
        // /rename <name> — SetPlayerName -> RPC 11 {PlayerID, Name, Success} broadcast pool-wide.
        new name[MAX_PLAYER_NAME + 1], newname[MAX_PLAYER_NAME + 1], result;
        GetPlayerName(playerid, name, sizeof(name));
        strmid(newname, cmdtext, 8, strlen(cmdtext), sizeof(newname));
        result = SetPlayerName(playerid, newname);
        printf("[rpc] rename %s -> %s result=%d", name, newname, result);
    }
    else if(strcmp("/vw", cmdtext, true, 3) == 0)
    {
        // /vw <n> — SetPlayerVirtualWorld: RPC 48 goes to 0.3.DL clients only (player_impl.hpp
        // returns early for 0.3.7); the observable effect for us is the stream-out (RPC 163)
        // for everyone else and the stream-in (RPC 32) when we come back.
        new name[MAX_PLAYER_NAME + 1], n = strval(cmdtext[4]);
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerVirtualWorld(playerid, n);
        printf("[rpc] vw %s world=%d", name, n);
    }
    else if(strcmp("/bounds", cmdtext, true) == 0)
    {
        // SetPlayerWorldBounds(maxX, minX, maxY, minY) -> RPC 17 {coords vec4} in that order.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetPlayerWorldBounds(playerid, x + 500.0, x - 500.0, y + 500.0, y - 500.0);
        printf("[rpc] bounds %s x %.1f..%.1f y %.1f..%.1f", name, x - 500.0, x + 500.0, y - 500.0, y + 500.0);
    }
    else if(strcmp("/clock", cmdtext, true, 6) == 0)
    {
        // /clock 0|1 — TogglePlayerClock -> RPC 30 {Toggle u8}.
        new name[MAX_PLAYER_NAME + 1], n = strval(cmdtext[7]);
        GetPlayerName(playerid, name, sizeof(name));
        TogglePlayerClock(playerid, n != 0);
        printf("[rpc] clock %s shown=%d", name, n != 0);
    }
    else if(strcmp("/bubble", cmdtext, true, 7) == 0)
    {
        // /bubble <text> — SetPlayerChatBubble -> RPC 59 to our STREAMERS only (skipFrom).
        new name[MAX_PLAYER_NAME + 1], text[64];
        GetPlayerName(playerid, name, sizeof(name));
        strmid(text, cmdtext, 8, strlen(cmdtext), sizeof(text));
        SetPlayerChatBubble(playerid, text, 0xFFFF00FF, 50.0, 5000);
        printf("[rpc] bubble %s text=%s", name, text);
    }
    else if(strcmp("/animclear", cmdtext, true) == 0)
    {
        // ClearAnimations(SYNC_ALL) -> RPC 87 ClearPlayerTasks {PlayerID} to everyone streamed + us.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ClearAnimations(playerid, SYNC_ALL);
        printf("[rpc] animclear %s", name);
    }
    else if(strcmp("/anim", cmdtext, true) == 0)
    {
        // ApplyAnimation(SYNC_ALL) -> RPC 86 {PlayerID, lib, name, delta, bits, time} to everyone streamed + us.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ApplyAnimation(playerid, "DANCING", "DAN_Down_A", 4.1, true, false, false, false, 0, SYNC_ALL);
        printf("[rpc] anim %s DANCING:DAN_Down_A", name);
    }
    else if(strcmp("/pedanim", cmdtext, true) == 0)
    {
        // ApplyAnimation PED:handsup (loop) to EVERY connected player -> RPC 86 carrying the PED
        // library (the only one the remote-ped rig plays). O2 rig verification command.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        for(new i = 0; i < MAX_PLAYERS; i++)
        {
            if(IsPlayerConnected(i)) ApplyAnimation(i, "PED", "handsup", 4.1, true, true, false, false, 0, SYNC_ALL);
        }
        printf("[rpc] pedanim %s PED:handsup all", name);
    }
    else if(strcmp("/pedanimc", cmdtext, true) == 0)
    {
        // ClearAnimations(SYNC_ALL) for every connected player -> RPC 87 (back to pose-driven clips).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        for(new i = 0; i < MAX_PLAYERS; i++)
        {
            if(IsPlayerConnected(i)) ClearAnimations(i, SYNC_ALL);
        }
        printf("[rpc] pedanimc %s all", name);
    }
    else if(strcmp("/actanim2", cmdtext, true) == 0)
    {
        // ApplyActorAnimation PED:handsup (looping, NO immediate clear) -> RPC 173 with the PED
        // library. O2 actor-rig verification command (the old /actoranim uses DANCING + clears).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofActor == INVALID_ACTOR_ID) { printf("[rpc] actanim2 %s no-actor", name); return 1; }
        ApplyActorAnimation(gProofActor, "PED", "handsup", 4.1, true, true, false, false, 0);
        printf("[rpc] actanim2 %s actor=%d PED:handsup", name, gProofActor);
    }
    else if(strcmp("/streamoff", cmdtext, true) == 0)
    {
        // StopAudioStreamForPlayer -> RPC 42 (empty).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        StopAudioStreamForPlayer(playerid);
        printf("[rpc] streamoff %s", name);
    }
    else if(strcmp("/stream", cmdtext, true, 7) == 0)
    {
        // /stream <url> — PlayAudioStreamForPlayer -> RPC 41 {URL, Position, Distance, Usepos}.
        new name[MAX_PLAYER_NAME + 1], url[128];
        GetPlayerName(playerid, name, sizeof(name));
        strmid(url, cmdtext, 8, strlen(cmdtext), sizeof(url));
        PlayAudioStreamForPlayer(playerid, url, 0.0, 0.0, 0.0, 50.0, false);
        printf("[rpc] stream %s url=%s", name, url);
    }
    else if(strcmp("/specoff", cmdtext, true) == 0)
    {
        // TogglePlayerSpectating(false) -> RPC 124 {Enable u32 0}; the server arms
        // toSpawn_/leavingSpec_ and the client must re-request spawn (129 -> 52).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        TogglePlayerSpectating(playerid, false);
        printf("[rpc] specoff %s", name);
    }
    else if(strcmp("/spec", cmdtext, true, 5) == 0)
    {
        // /spec <id> — PlayerSpectatePlayer -> RPC 124 {Enable 1} + 126 {PlayerID, SpecCamMode};
        // the server sets PLAYER_STATE_SPECTATING itself ([spec] oracle in OnPlayerStateChange).
        new name[MAX_PLAYER_NAME + 1], target = strval(cmdtext[6]);
        GetPlayerName(playerid, name, sizeof(name));
        PlayerSpectatePlayer(playerid, target, SPECTATE_MODE_NORMAL);
        printf("[rpc] spec %s target=%d", name, target);
    }
    else if(strcmp("/spawninfo", cmdtext, true) == 0)
    {
        // SetSpawnInfo -> RPC 68 (team, skin 101, +5 m east, 90 deg, deagle 50): the next
        // respawn uses it (the [spawn] oracle then prints skin=101).
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetSpawnInfo(playerid, 255, 101, x + 5.0, y, z, 90.0, WEAPON_DEAGLE, 50, WEAPON_FIST, 0, WEAPON_FIST, 0);
        printf("[rpc] spawninfo %s skin=101 at %.1f %.1f %.1f angle=90.0", name, x + 5.0, y, z);
    }
    else if(strcmp("/forceclass", cmdtext, true) == 0)
    {
        // ForceClassSelection -> RPC 74 (empty): the next respawn goes through class selection ([cls]).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ForceClassSelection(playerid);
        printf("[rpc] forceclass %s", name);
    }
    else if(strcmp("/deathmsg", cmdtext, true) == 0)
    {
        // SendDeathMessage -> RPC 55 {KillerID u16, PlayerID u16, reason u8} to everyone.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        SendDeathMessage(playerid, playerid, WEAPON:24);
        printf("[rpc] deathmsg %s killer=%d killee=%d reason=24", name, playerid, playerid);
    }
    else if(strcmp("/mypos", cmdtext, true) == 0)
    {
        // The server's view of our position + state (packet 212 writes pos_ and keeps Spectating).
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        printf("[mypos] %s %.1f %.1f %.1f state=%d", name, x, y, z, _:GetPlayerState(playerid));
    }
    else if(strcmp("/pool", cmdtext, true) == 0)
    {
        // [pool] oracle (2026-10-17 finding 3): the server-side truth for EVERY connected
        // player — virtual world, state, position — so the streamer's inputs are visible
        // (player_pool.hpp onPlayerUpdate streams same-world, non-spectating players in
        // stream_radius). IsPlayerStreamedIn shows the pair state from OUR side.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        for(new i = 0; i < MAX_PLAYERS; i++)
        {
            if(!IsPlayerConnected(i)) continue;
            GetPlayerName(i, name, sizeof(name));
            GetPlayerPos(i, x, y, z);
            printf("[pool] id=%d %s vw=%d state=%d pos=%.1f,%.1f,%.1f streamedForMe=%d", i, name,
                GetPlayerVirtualWorld(i), _:GetPlayerState(i), x, y, z, IsPlayerStreamedIn(i, playerid));
        }
    }
    // ---------------------------------------------------------------------
    // M5-10 session half B oracles (agent S2): passenger sync 211, vehicle
    // RPCs on OUR derby car, actors, explosion, building removal, attached
    // objects, player-object material. `[rpc] <cmd> <name> …` per command.
    // ---------------------------------------------------------------------
    else if(strcmp("/state", cmdtext, true) == 0)
    {
        // The passenger-sync oracle: PLAYER_STATE_PASSENGER (3) must HOLD while
        // the client streams packet 211 (a stray 207 flips it to ONFOOT 1).
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        printf("[state] %s state=%d vehicle=%d seat=%d", name, _:GetPlayerState(playerid), GetPlayerVehicleID(playerid), GetPlayerVehicleSeat(playerid));
    }
    else if(strcmp("/vhp", cmdtext, true, 4) == 0)
    {
        // /vhp <hp> — SetVehicleHealth on our derby car -> RPC 147 to its streamers.
        new name[MAX_PLAYER_NAME + 1], Float:hp = floatstr(cmdtext[5]), veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vhp %s no-car", name); return 1; }
        SetVehicleHealth(veh, hp);
        printf("[rpc] vhp %s vehicle=%d hp=%.1f", name, veh, hp);
    }
    else if(strcmp("/vpos", cmdtext, true) == 0)
    {
        // SetVehiclePos +5 m east -> RPC 159.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vpos %s no-car", name); return 1; }
        GetVehiclePos(veh, x, y, z);
        SetVehiclePos(veh, x + 5.0, y, z);
        printf("[rpc] vpos %s vehicle=%d to %.1f %.1f %.1f", name, veh, x + 5.0, y, z);
    }
    else if(strcmp("/tome", cmdtext, true) == 0)
    {
        // Browser-verification helper (quirk-e workaround): teleport MY derby car
        // 4 m beside me so it streams in locally -> RPC 159 to streamers.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] tome %s no-car", name); return 1; }
        GetPlayerPos(playerid, x, y, z);
        SetVehiclePos(veh, x + 4.0, y, z + 0.5);
        LinkVehicleToInterior(veh, GetPlayerInterior(playerid));
        printf("[rpc] tome %s vehicle=%d to %.1f %.1f %.1f", name, veh, x + 4.0, y, z + 0.5);
    }
    else if(strcmp("/vang", cmdtext, true, 5) == 0)
    {
        // /vang <deg> — SetVehicleZAngle -> RPC 160 (degrees).
        new name[MAX_PLAYER_NAME + 1], Float:deg = floatstr(cmdtext[6]), veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vang %s no-car", name); return 1; }
        SetVehicleZAngle(veh, deg);
        printf("[rpc] vang %s vehicle=%d angle=%.1f", name, veh, deg);
    }
    else if(strcmp("/vvel", cmdtext, true) == 0)
    {
        // SetVehicleVelocity on our car -> RPC 91 to its DRIVER only (no vehicle id on the wire).
        new name[MAX_PLAYER_NAME + 1], veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vvel %s no-car", name); return 1; }
        SetVehicleVelocity(veh, 0.0, 0.0, 0.3);
        printf("[rpc] vvel %s vehicle=%d 0.0 0.0 0.3 driver=%d", name, veh, GetPlayerVehicleID(playerid) == veh);
    }
    else if(strcmp("/vparams", cmdtext, true) == 0)
    {
        // SetVehicleParamsEx (engine on, lights on, doors locked, boot open) -> RPC 24; [vparams] echoes GetVehicleParamsEx.
        new name[MAX_PLAYER_NAME + 1], veh = gPlayerVehicleID[playerid];
        new VEHICLE_PARAMS:engine, VEHICLE_PARAMS:lights, VEHICLE_PARAMS:alarm, VEHICLE_PARAMS:doors, VEHICLE_PARAMS:bonnet, VEHICLE_PARAMS:boot, VEHICLE_PARAMS:objective;
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vparams %s no-car", name); return 1; }
        SetVehicleParamsEx(veh, VEHICLE_PARAMS_ON, VEHICLE_PARAMS_ON, VEHICLE_PARAMS_OFF, VEHICLE_PARAMS_ON, VEHICLE_PARAMS_OFF, VEHICLE_PARAMS_ON, VEHICLE_PARAMS_OFF);
        printf("[rpc] vparams %s vehicle=%d engine=1 lights=1 alarm=0 doors=1 bonnet=0 boot=1 objective=0", name, veh);
        GetVehicleParamsEx(veh, engine, lights, alarm, doors, bonnet, boot, objective);
        printf("[vparams] %s vehicle=%d engine=%d lights=%d alarm=%d doors=%d bonnet=%d boot=%d objective=%d", name, veh, _:engine, _:lights, _:alarm, _:doors, _:bonnet, _:boot, _:objective);
    }
    else if(strcmp("/vplate", cmdtext, true, 7) == 0)
    {
        // /vplate <text> — SetVehicleNumberPlate -> RPC 123.
        new name[MAX_PLAYER_NAME + 1], veh = gPlayerVehicleID[playerid], plate[32];
        strmid(plate, cmdtext, 8, strlen(cmdtext), sizeof(plate));
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vplate %s no-car", name); return 1; }
        SetVehicleNumberPlate(veh, plate);
        printf("[rpc] vplate %s vehicle=%d plate=%s", name, veh, plate);
    }
    else if(strcmp("/vdmg", cmdtext, true) == 0)
    {
        // UpdateVehicleDamageStatus(panels, doors, lights, tires) -> RPC 106.
        new name[MAX_PLAYER_NAME + 1], veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vdmg %s no-car", name); return 1; }
        UpdateVehicleDamageStatus(veh, VEHICLE_PANEL_STATUS:0x00000011, VEHICLE_DOOR_STATUS:0x00000022, VEHICLE_LIGHT_STATUS:3, VEHICLE_TYRE_STATUS:4);
        printf("[rpc] vdmg %s vehicle=%d panels=17 doors=34 lights=3 tires=4", name, veh);
    }
    else if(strcmp("/vdetach", cmdtext, true) == 0)
    {
        // RPC 106: front bumper opened+damaged (native detached), front-left door missing.
        new name[MAX_PLAYER_NAME + 1], veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vdetach %s no-car", name); return 1; }
        UpdateVehicleDamageStatus(veh, VEHICLE_PANEL_STATUS:0x00300000, VEHICLE_DOOR_STATUS:0x00040000, VEHICLE_LIGHT_STATUS:0, VEHICLE_TYRE_STATUS:0);
        printf("[rpc] vdetach %s vehicle=%d panels=3145728 doors=262144", name, veh);
    }
    else if(strcmp("/vkill", cmdtext, true) == 0)
    {
        // SetVehicleHealth 0 -> RPC 147 (hp 0); the CLIENT then reports RPC 136
        // VehicleDeath and OnVehicleDeath fires once the car is unoccupied ([vdeath]).
        new name[MAX_PLAYER_NAME + 1], veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vkill %s no-car", name); return 1; }
        SetVehicleHealth(veh, 0.0);
        printf("[rpc] vkill %s vehicle=%d", name, veh);
    }
    else if(strcmp("/vint", cmdtext, true, 5) == 0)
    {
        // /vint <id> — LinkVehicleToInterior -> RPC 65.
        new name[MAX_PLAYER_NAME + 1], id = strval(cmdtext[6]), veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vint %s no-car", name); return 1; }
        LinkVehicleToInterior(veh, id);
        printf("[rpc] vint %s vehicle=%d interior=%d", name, veh, id);
    }
    else if(strcmp("/vmod", cmdtext, true) == 0)
    {
        // AddVehicleComponent 1010 (10x nitro, SCM-event RPC) then RemoveVehicleComponent -> RPC 57.
        new name[MAX_PLAYER_NAME + 1], veh = gPlayerVehicleID[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vmod %s no-car", name); return 1; }
        AddVehicleComponent(veh, 1010);
        RemoveVehicleComponent(veh, 1010);
        printf("[rpc] vmod %s vehicle=%d component=1010 added+removed", name, veh);
    }
    // Tuning-visual fixture (docs/tuning-visual-2026-10-30): these three LEAVE the change on a server vehicle so an
    // observer client can look at it. Target = the player's /vcsetup vehicle (gVcVehicle), else the derby car.
    // Train initial-placement proof: one locomotive at midpoint of track0 nodes 330-331.
    else if(strcmp("/trainsetup ", cmdtext, true, 12) == 0)
    {
        new model = strval(cmdtext[12]);
        if(model != 537 && model != 538 && model != 449) return 1;
        if(gVcVehicle[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gVcVehicle[playerid]);
        DestroyPlayerVehicle(playerid); // disable derby auto-reseat before teleport
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        SetPlayerPos(playerid, 1718.0, -1950.3, 13.6);
        SetPlayerFacingAngle(playerid, 180.0);
        SetCameraBehindPlayer(playerid);
        gVcVehicle[playerid] = AddStaticVehicleEx(model, 1718.0, -1953.75, 12.55, 0.0, 1, 1, -1);
        new Float:x, Float:y, Float:z, Float:a;
        GetVehiclePos(gVcVehicle[playerid], x, y, z);
        GetVehicleZAngle(gVcVehicle[playerid], a);
        printf("[trainsetup] player=%d vehicle=%d model=%d pos=%.6f,%.6f,%.6f angle=%.3f", playerid, gVcVehicle[playerid], GetVehicleModel(gVcVehicle[playerid]), x, y, z, a);
        return 1;
    }
    else if(strcmp("/trainwatch", cmdtext, true) == 0)
    {
        DestroyPlayerVehicle(playerid); // disable derby auto-reseat before teleport
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        SetPlayerPos(playerid, 1710.0, -1942.0, 13.8);
        SetPlayerFacingAngle(playerid, 180.0);
        SetCameraBehindPlayer(playerid);
        printf("[trainwatch] player=%d", playerid);
        return 1;
    }
    else if(strcmp("/vtunecar ", cmdtext, true, 10) == 0)
    {
        // /vtunecar <model> — replace the /vcsetup vehicle by <model> at the same spot (2443,-1655,12.9), unoccupied.
        new name[MAX_PLAYER_NAME + 1], model = strval(cmdtext[10]);
        GetPlayerName(playerid, name, sizeof(name));
        if(model < 400 || model > 611) { printf("[rpc] vtunecar %s bad-model=%d", name, model); return 1; }
        if(gVcVehicle[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gVcVehicle[playerid]);
        gVcVehicle[playerid] = CreateVehicle(model, 2443.0, -1655.0, 12.9, 0.0, 1, 1, -1);
        printf("[rpc] vtunecar %s vehicle=%d model=%d", name, gVcVehicle[playerid], GetVehicleModel(gVcVehicle[playerid]));
    }
    else if(strcmp("/vmodkeep ", cmdtext, true, 10) == 0)
    {
        // /vmodkeep <componentid> — AddVehicleComponent (RPC 96) and KEEP it (unlike /vmod, which removes it at once).
        new name[MAX_PLAYER_NAME + 1], component = strval(cmdtext[10]), veh = gVcVehicle[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) veh = gPlayerVehicleID[playerid];
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vmodkeep %s no-car", name); return 1; }
        new bool:added = AddVehicleComponent(veh, component);
        printf("[rpc] vmodkeep %s vehicle=%d model=%d component=%d added=%d", name, veh, GetVehicleModel(veh), component, _:added);
    }
    else if(strcmp("/vpaint ", cmdtext, true, 8) == 0)
    {
        // /vpaint <0-2> — ChangeVehiclePaintjob (RPC 96 paintjob) and keep it.
        new name[MAX_PLAYER_NAME + 1], paintjob = strval(cmdtext[8]), veh = gVcVehicle[playerid];
        GetPlayerName(playerid, name, sizeof(name));
        if(veh == INVALID_VEHICLE_ID) veh = gPlayerVehicleID[playerid];
        if(veh == INVALID_VEHICLE_ID) { printf("[rpc] vpaint %s no-car", name); return 1; }
        if(paintjob < 0 || paintjob > 2) { printf("[rpc] vpaint %s bad-paintjob=%d", name, paintjob); return 1; }
        new bool:changed = ChangeVehiclePaintjob(veh, paintjob);
        printf("[rpc] vpaint %s vehicle=%d model=%d paintjob=%d changed=%d", name, veh, GetVehicleModel(veh), paintjob, _:changed);
    }
    // Trailer/plane fixture (docs/trailers-planes-2026-10-30): three NEW commands, no existing command changed.
    else if(strcmp("/trailerfree", cmdtext, true, 12) == 0)
    {
        // /trailerfree [403|514|515] - a tow-bar cab (default Linerunner 403) + trailer 435, UNLINKED (no
        // AttachTrailerToVehicle: unlike /trailer, whose Sentinel has no tow bar). Both head north in line on the player's
        // z: cab 6 m east of the player, trailer 16 m behind (south of) the cab, so the trailer's hookup frame is ~7 m
        // from the cab's misc_a tow bar and the driver's client must hitch it by reversing.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, model = 403;
        GetPlayerName(playerid, name, sizeof(name));
        if(strlen(cmdtext) > 13) model = strval(cmdtext[13]);
        if(model != 403 && model != 514 && model != 515) { printf("[rpc] trailerfree %s bad-model=%d", name, model); return 1; }
        GetPlayerPos(playerid, x, y, z);
        // Spawn heights pinned by the 2026-10-30 browser height probe (docs/trailers-planes-2026-10-30/
        // fixture-heights-amendment): the COL surface here is ~9.85 (player rest origin 10.74), the cab hull
        // settles at origin 11.54 on 6 grounded wheels (spawned 11.6), and a trailer at 11.0 keeps its hookup
        // within ~0.46 m of the settled misc_a tow bar (the native |dz| < 1.0 ScanForTowLink limit).
        new cab = CreateVehicle(model, x + 6.0, y, 11.6, 0.0, 1, 1, -1);
        new trailerid = CreateVehicle(435, x + 6.0, y - 16.0, 11.0, 0.0, 1, 1, -1);
        printf("[rpc] trailerfree %s cab=%d model=%d trailer=%d model=435 at %.1f %.1f %.1f cabTrailer=%d", name, cab, model, trailerid, x, y, z, GetVehicleTrailer(cab));
    }
    else if(strcmp("/trailercheck ", cmdtext, true, 14) == 0)
    {
        // /trailercheck <cab vehicle id> - the server's own link state (updated from the driver's 200 TrailerID).
        new name[MAX_PLAYER_NAME + 1], cab = strval(cmdtext[14]);
        GetPlayerName(playerid, name, sizeof(name));
        if(cab < 1 || cab >= MAX_VEHICLES || GetVehicleModel(cab) == 0) { printf("[rpc] trailercheck %s bad-vehicle=%d", name, cab); return 1; }
        printf("[rpc] trailercheck %s cab=%d trailer=%d attached=%d", name, cab, GetVehicleTrailer(cab), _:IsTrailerAttachedToVehicle(cab));
    }
    else if(strcmp("/airfield", cmdtext, true, 9) == 0)
    {
        // /airfield [model] - teleport to the SOUTH end of the Las Venturas airport runway (a flat 40 m wide strip,
        // x 1457.4..1497.4, y 1143..1656 continuous, surface z ~9.9; docs/trailers-planes-2026-10-30/evidence) and, for
        // model 400-611, put that vehicle on the centre line (1477.4, 1160) heading north with ~500 m of straight ahead,
        // unoccupied, the player 5 m west of it. Model 0 or no argument = teleport only (room for /trailerfree).
        new name[MAX_PLAYER_NAME + 1], model = 0;
        GetPlayerName(playerid, name, sizeof(name));
        if(strlen(cmdtext) > 10) model = strval(cmdtext[10]);
        if(model != 0 && (model < 400 || model > 611)) { printf("[rpc] airfield %s bad-model=%d", name, model); return 1; }
        ClearVehicleCombatProof(playerid);
        ClearPlayProof(playerid);
        ClearVehicleProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerVirtualWorld(playerid, 0);
        TogglePlayerControllable(playerid, true);
        SetPlayerHealth(playerid, 100.0);
        SetPlayerArmour(playerid, 0.0);
        // y 1650 + heading 180 (nose north, -Y): the take-off roll runs the full ~478 m of usable strip
        // (y 1172..1656) and lifts ~120 m before the blast-deflector wall `blastdef01_lvS` (vegasS.ipl
        // 7979 at (1477.4, 1172.4)). Empirical (gates 18-21): from y 1180 heading 0 (+Y) the 40 m/s
        // rotation point lands exactly at the strip END - the plane exits into the hills before D.
        SetPlayerPos(playerid, 1472.4, 1650.0, 10.9);
        SetPlayerFacingAngle(playerid, 270.0);
        SetCameraBehindPlayer(playerid);
        if(model != 0)
        {
            // Spawn height pinned by the 2026-10-30 browser height probe: the COL surface is ~9.85 and the plane
            // hull hangs well below its origin, so the old `9.9 - wz + 0.4` left the hull intersecting the runway
            // (pushed out chaotically, 0 grounded wheels). 11.8 drops it clear onto its landing gear.
            gVcVehicle[playerid] = CreateVehicle(model, 1477.4, 1650.0, 11.8, 180.0, 1, 1, -1);
            gVcActive[playerid] = true;
        }
        printf("[rpc] airfield %s vehicle=%d model=%d at 1477.4 1650.0 %.2f heading=180 player=1472.4 1650.0 10.9", name, gVcVehicle[playerid], model, 11.8);
    }
    // Controlled fixture-only probe: lift a stopped, piloted Rustler into free air.
    // This produces an artificial initial state, not a takeoff or C-F gate pass.
    else if(strcmp("/plift", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], vehicle = GetPlayerVehicleID(playerid);
        new Float:x, Float:y, Float:z, Float:vx, Float:vy, Float:vz;
        GetPlayerName(playerid, name, sizeof(name));
        if(GetPlayerState(playerid) != PLAYER_STATE_DRIVER || vehicle == INVALID_VEHICLE_ID || GetVehicleModel(vehicle) != 476)
        {
            printf("[plift] %s refused state=%d vehicle=%d", name, _:GetPlayerState(playerid), vehicle);
            return 1;
        }
        GetVehiclePos(vehicle, x, y, z);
        GetVehicleVelocity(vehicle, vx, vy, vz);
        if(vx * vx + vy * vy + vz * vz > 0.0001)
        {
            printf("[plift] %s refused moving velocity=%.5f,%.5f,%.5f", name, vx, vy, vz);
            return 1;
        }
        SetVehiclePos(vehicle, x, y, z + 100.0);
        SetVehicleVelocity(vehicle, 0.0, 0.0, 0.0);
        printf("[plift] %s vehicle=%d before=%.5f,%.5f,%.5f target=%.5f,%.5f,%.5f velocity=%.5f,%.5f,%.5f", name, vehicle, x, y, z, x, y, z + 100.0, vx, vy, vz);
    }
    else if(strcmp("/actorpos", cmdtext, true) == 0)
    {
        // SetActorPos +2 m -> RPC 176 to the actor's streamers (ordered before /actor: prefix match).
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofActor == INVALID_ACTOR_ID) { printf("[rpc] actorpos %s no-actor", name); return 1; }
        GetActorPos(gProofActor, x, y, z);
        SetActorPos(gProofActor, x, y + 2.0, z);
        SetActorFacingAngle(gProofActor, 180.0);
        printf("[rpc] actorpos %s actor=%d to %.1f %.1f %.1f angle=180.0", name, gProofActor, x, y + 2.0, z);
    }
    else if(strcmp("/actorhp", cmdtext, true) == 0)
    {
        // SetActorHealth 42 -> RPC 178.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofActor == INVALID_ACTOR_ID) { printf("[rpc] actorhp %s no-actor", name); return 1; }
        SetActorHealth(gProofActor, 42.0);
        printf("[rpc] actorhp %s actor=%d hp=42.0", name, gProofActor);
    }
    else if(strcmp("/actoranim", cmdtext, true) == 0)
    {
        // ApplyActorAnimation (looping) -> RPC 173, then ClearActorAnimations -> RPC 174.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofActor == INVALID_ACTOR_ID) { printf("[rpc] actoranim %s no-actor", name); return 1; }
        ApplyActorAnimation(gProofActor, "DANCING", "DAN_Down_A", 4.1, true, false, false, false, 0);
        ClearActorAnimations(gProofActor);
        printf("[rpc] actoranim %s actor=%d DANCING:DAN_Down_A then clear", name, gProofActor);
    }
    else if(strcmp("/actorh", cmdtext, true) == 0)
    {
        // DestroyActor -> RPC 172 to its streamers.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gProofActor == INVALID_ACTOR_ID) { printf("[rpc] actorh %s no-actor", name); return 1; }
        DestroyActor(gProofActor);
        printf("[rpc] actorh %s actor=%d destroyed", name, gProofActor);
        gProofActor = INVALID_ACTOR_ID;
    }
    else if(strcmp("/actor", cmdtext, true) == 0)
    {
        // CreateActor (skin 101) 3 m beside the player -> RPC 171 to everyone it streams for.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        if(gProofActor != INVALID_ACTOR_ID) DestroyActor(gProofActor);
        gProofActor = CreateActor(101, x + 3.0, y, z, 90.0);
        printf("[rpc] actor %s actor=%d skin=101 at %.1f %.1f %.1f angle=90.0", name, gProofActor, x + 3.0, y, z);
    }
    else if(strcmp("/boom", cmdtext, true) == 0)
    {
        // CreateExplosion (type 12, radius 10) 6 m ahead -> RPC 79 to players in range.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        CreateExplosion(x + 6.0, y, z, 12, 10.0);
        printf("[rpc] boom %s type=12 radius=10.0 at %.1f %.1f %.1f", name, x + 6.0, y, z);
    }
    else if(strcmp("/boom ", cmdtext, true, 6) == 0)
    {
        // /boom <type 0-13> - CreateExplosion AT the player's position with that type -> RPC 79 to
        // players in range. No/bad or out-of-range type falls back to 12 (the classic /boom value);
        // no damage proofing here, the browser gate only exercises the visuals per type.
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, type = cmdtext[6] != '\0' ? strval(cmdtext[6]) : 12;
        if(type < 0 || type > 13) type = 12;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        CreateExplosion(x, y, z, type, 10.0);
        printf("[rpc] boom %s type=%d radius=10.0 at %.1f %.1f %.1f", name, type, x, y, z);
    }
    else if(strcmp("/rmbuilding", cmdtext, true) == 0)
    {
        // RemoveBuildingForPlayer -> RPC 43 (model 615, radius 250 around the player).
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        RemoveBuildingForPlayer(playerid, 615, x, y, z, 250.0);
        printf("[rpc] rmbuilding %s model=615 at %.1f %.1f %.1f radius=250.0", name, x, y, z);
    }
    else if(strcmp("/attach", cmdtext, true) == 0)
    {
        // SetPlayerAttachedObject index 0 (hat 19487 on the head bone) -> RPC 113 Create=1 to our streamers + us,
        // then RemovePlayerAttachedObject -> RPC 113 Create=0.
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerAttachedObject(playerid, 0, 19487, 2, 0.1, 0.0, 0.0, 0.0, 0.0, 90.0, 1.0, 1.0, 1.0, 0, 0);
        printf("[rpc] attach %s index=0 model=19487 bone=2", name);
        RemovePlayerAttachedObject(playerid, 0);
        printf("[rpc] attach %s index=0 removed", name);
    }
    else if(strcmp("/erterrain", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        // 2026-11-01: (2536,-1681) sits in a HOLE of the lae2_landhub04 collision mesh — the
        // section's trimesh (146 verts / 248 faces, re-checked against the byte-identical 2026-10-12
        // asset build) simply has no triangle under that column, so the ped falls through a world
        // that renders fine (Node ray probes: section center HIT Z12.53, arena MISS; full dossier in
        // samp-web/docs/melee-fixture-2026-10-31/browser/erterrain-fall-defect-2026-11-01). Moved to
        // the verified-solid patch (2525.7,-1688.9, floor Z~12.6, clear overhead, level 4x4 m).
        SetPlayerPos(playerid, 2525.7, -1688.9, 13.4);
        SetPlayerFacingAngle(playerid, 0.0);
        SetCameraBehindPlayer(playerid);
        printf("[erterrain] %s interior=0 position=2525.7,-1688.9,13.4", name);
    }
    else if(strcmp("/planeobserve", cmdtext, true, 13) == 0)
    {
        // Move only the observer to the current server position of a piloted plane.
        new pilot = strval(cmdtext[14]), vehicle;
        new Float:x, Float:y, Float:z;
        if(!IsPlayerConnected(pilot) || GetPlayerState(pilot) != PLAYER_STATE_DRIVER) return 1;
        vehicle = GetPlayerVehicleID(pilot);
        if(GetVehicleModel(vehicle) != 476) return 1;
        GetVehiclePos(vehicle, x, y, z);
        SetPlayerPos(playerid, x + 15.0, y, z + 8.0);
        SetPlayerCameraPos(playerid, x + 15.0, y, z + 8.0);
        SetPlayerCameraLookAt(playerid, x, y, z, CAMERA_CUT);
        printf("[planeobserve] observer=%d pilot=%d vehicle=%d pos=%.2f,%.2f,%.2f", playerid, pilot, vehicle, x, y, z);
    }
    else if(strcmp("/planeview", cmdtext, true) == 0)
    {
        // Fixed observer camera at the measured natural-climb witness position.
        SetPlayerCameraPos(playerid, 1468.0, 1470.0, 27.0);
        SetPlayerCameraLookAt(playerid, 1483.0, 1487.0, 22.0, CAMERA_CUT);
        printf("[planeview] %d", playerid);
    }
    else if(strcmp("/paraview", cmdtext, true) == 0)
    {
        // High, fixed camera for observing /fallproof through open air. The
        // browser proof must inspect the captured frame for actual occlusion.
        SetPlayerCameraPos(playerid, 2518.0, -1710.0, 65.0);
        SetPlayerCameraLookAt(playerid, 2536.0, -1692.0, 65.0, CAMERA_CUT);
        printf("[paraview] %d", playerid);
    }
    else if(strcmp("/erterrainview", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetPlayerCameraPos(playerid, x + 4.0, y - 7.0, z + 2.5);
        SetPlayerCameraLookAt(playerid, x, y, z - 0.3, CAMERA_CUT);
        printf("[erterrainview] %s", name);
    }
    else if(strcmp("/erterraincheck", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        printf("[erterraincheck] %s interior=%d position=%.5f,%.5f,%.5f state=%d", name, GetPlayerInterior(playerid), x, y, z, _:GetPlayerState(playerid));
    }
    else if(strcmp("/erattach", cmdtext, true) == 0)
    {
        ErClearAttachmentProof(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerPos(playerid, 2536.0, -1692.0, 14.2);
        gEr7Parent[playerid] = CreateObject(1365, 2540.0, -1675.0, 25.0, 0.0, 0.0, 0.0, 200.0);
        gEr7Child[playerid] = CreateObject(1502, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 200.0);
        gEr7Fixed[playerid] = CreateObject(1502, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 200.0);
        gEr7Nested[playerid] = CreateObject(18646, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 200.0);
        AttachObjectToObject(gEr7Child[playerid], gEr7Parent[playerid], 0.0, 2.0, 1.0, 0.0, 0.0, 30.0, true);
        AttachObjectToObject(gEr7Fixed[playerid], gEr7Parent[playerid], 0.0, -2.0, 1.0, 0.0, 0.0, 15.0, false);
        AttachObjectToObject(gEr7Nested[playerid], gEr7Child[playerid], 0.5, 0.0, 2.0, 0.0, 0.0, 0.0, true);
        SetPlayerCameraPos(playerid, 2540.0, -1686.0, 30.0);
        SetPlayerCameraLookAt(playerid, 2540.0, -1675.0, 26.0);
        printf("[erattach] %d parent=%d child=%d fixed=%d nested=%d", playerid, gEr7Parent[playerid], gEr7Child[playerid], gEr7Fixed[playerid], gEr7Nested[playerid]);
    }
    else if(strcmp("/erattachmove", cmdtext, true) == 0)
    {
        MoveObject(gEr7Parent[playerid], 2544.0, -1675.0, 25.0, 2.0, 0.0, 0.0, 90.0);
        printf("[erattachmove] %d", playerid);
    }
    else if(strcmp("/erattachhide", cmdtext, true) == 0)
    {
        DestroyObject(gEr7Parent[playerid]);
        gEr7Parent[playerid] = INVALID_OBJECT_ID;
        printf("[erattachhide] %d", playerid);
    }
    else if(strcmp("/erattachreturn", cmdtext, true) == 0)
    {
        if(gEr7Parent[playerid] != INVALID_OBJECT_ID) DestroyObject(gEr7Parent[playerid]);
        gEr7Parent[playerid] = CreateObject(1365, 2540.0, -1675.0, 25.0, 0.0, 0.0, 45.0, 200.0);
        printf("[erattachreturn] %d parent=%d", playerid, gEr7Parent[playerid]);
    }
    else if(strcmp("/ervehattach", cmdtext, true) == 0)
    {
        if(gEr7VehicleObject[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gEr7VehicleObject[playerid]);
        if(gEr7Vehicle[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gEr7Vehicle[playerid]);
        gEr7Vehicle[playerid] = CreateVehicle(500, 2550.0, -1675.0, 15.0, 0.0, 1, 1, -1);
        gEr7VehicleObject[playerid] = CreatePlayerObject(playerid, 18646, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 200.0);
        AttachPlayerObjectToVehicle(playerid, gEr7VehicleObject[playerid], gEr7Vehicle[playerid], 0.0, 1.0, 1.5, 0.0, 0.0, 0.0);
        SetPlayerCameraPos(playerid, 2550.0, -1685.0, 19.0);
        SetPlayerCameraLookAt(playerid, 2550.0, -1675.0, 16.0);
        printf("[ervehattach] %d vehicle=%d object=%d", playerid, gEr7Vehicle[playerid], gEr7VehicleObject[playerid]);
    }
    else if(strcmp("/ervehmove", cmdtext, true) == 0)
    {
        SetVehiclePos(gEr7Vehicle[playerid], 2554.0, -1675.0, 16.0);
        SetVehicleZAngle(gEr7Vehicle[playerid], 90.0);
        printf("[ervehmove] %d", playerid);
    }
    else if(strcmp("/errootattach", cmdtext, true) == 0 || strcmp("/errootpeer", cmdtext, true) == 0)
    {
        new target = playerid;
        if(strcmp("/errootpeer", cmdtext, true) == 0) target = ErAttachmentPeer();
        if(target == INVALID_PLAYER_ID) return SendClientMessage(playerid, COLOR_WHITE, "Attachment peer is not connected");
        if(gEr7PlayerObject[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gEr7PlayerObject[playerid]);
        gEr7PlayerObject[playerid] = CreatePlayerObject(playerid, 18637, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 200.0);
        AttachPlayerObjectToPlayer(playerid, gEr7PlayerObject[playerid], target, 1.5, 0.0, 0.6, 0.0, 0.0, 0.0);
        printf("[errootattach] %d target=%d object=%d", playerid, target, gEr7PlayerObject[playerid]);
    }
    else if(strcmp("/erbones", cmdtext, true) == 0)
    {
        ErSetProofBones(playerid);
        printf("[erbones] %d", playerid);
    }
    else if(strcmp("/erbonereplace", cmdtext, true) == 0)
    {
        SetPlayerAttachedObject(playerid, 9, 18633, 5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.2, 1.2, 1.2, 0xFF00FF00, 0);
        printf("[erbonereplace] %d", playerid);
    }
    else if(strcmp("/erboneoff", cmdtext, true) == 0)
    {
        RemovePlayerAttachedObject(playerid, 8);
        RemovePlayerAttachedObject(playerid, 9);
        printf("[erboneoff] %d", playerid);
    }
    else if(strcmp("/erpeer", cmdtext, true) == 0)
    {
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerPos(playerid, 2498.0, -1675.0, 13.3);
        ErSetProofBones(playerid);
        printf("[erpeer] %d", playerid);
    }
    else if(strcmp("/erpeerout", cmdtext, true) == 0 || strcmp("/erpeerin", cmdtext, true) == 0 || strcmp("/erpeerskin", cmdtext, true) == 0)
    {
        new target = ErAttachmentPeer();
        if(target == INVALID_PLAYER_ID) return SendClientMessage(playerid, COLOR_WHITE, "Attachment peer is not connected");
        if(strcmp("/erpeerout", cmdtext, true) == 0) SetPlayerVirtualWorld(target, 99);
        else if(strcmp("/erpeerin", cmdtext, true) == 0) SetPlayerVirtualWorld(target, 0);
        else SetPlayerSkin(target, 300);
        printf("[erpeerchange] %d target=%d cmd=%s", playerid, target, cmdtext);
    }
    else if(strcmp("/erattachclear", cmdtext, true) == 0)
    {
        ErClearAttachmentProof(playerid);
        RemovePlayerAttachedObject(playerid, 8);
        RemovePlayerAttachedObject(playerid, 9);
        printf("[erattachclear] %d", playerid);
    }
    else if(strcmp("/erride", cmdtext, true) == 0)
    {
        ErClearCollision(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        gErColAddon[playerid] = CreatePlayerObject(playerid, 19379, 2565.0, -1675.0, 35.0, 0.0, 90.0, 0.0, 200.0);
        SetPlayerPos(playerid, 2567.0, -1674.0, 36.3);
        SetPlayerCameraPos(playerid, 2565.0, -1685.0, 42.0);
        SetPlayerCameraLookAt(playerid, 2566.0, -1675.0, 36.0);
        printf("[erride] %d object=%d", playerid, gErColAddon[playerid]);
    }
    else if(strcmp("/erridex", cmdtext, true) == 0)
    {
        MovePlayerObject(playerid, gErColAddon[playerid], 2569.0, -1675.0, 35.0, 2.0, 0.0, 90.0, 0.0);
        printf("[erridex] %d", playerid);
    }
    else if(strcmp("/errideup", cmdtext, true) == 0)
    {
        MovePlayerObject(playerid, gErColAddon[playerid], 2569.0, -1675.0, 38.0, 1.5, 0.0, 90.0, 0.0);
        printf("[errideup] %d", playerid);
    }
    else if(strcmp("/erriderot", cmdtext, true) == 0)
    {
        MovePlayerObject(playerid, gErColAddon[playerid], 2569.1, -1675.0, 38.0, 0.05, 0.0, 90.0, 90.0);
        printf("[erriderot] %d", playerid);
    }
    else if(strcmp("/erridetele", cmdtext, true) == 0)
    {
        SetPlayerObjectPos(playerid, gErColAddon[playerid], 2620.0, -1675.0, 38.0);
        printf("[erridetele] %d", playerid);
    }
    else if(strcmp("/erridewall", cmdtext, true) == 0)
    {
        if(gErColWall[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErColWall[playerid]);
        gErColWall[playerid] = CreatePlayerObject(playerid, 19353, 2568.5, -1674.0, 36.75, 0.0, 0.0, 0.0, 200.0);
        printf("[erridewall] %d", playerid);
    }
    else if(strcmp("/ernative", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ErClearCollision(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        gErColNative[playerid] = CreatePlayerObject(playerid, 3095, 2600.0, -1675.0, 35.0, 0.0, 0.0, 0.0, 200.0);
        gErColWall[playerid] = CreatePlayerObject(playerid, 3055, 2600.0, -1672.5, 37.5, 0.0, 0.0, 0.0, 200.0);
        gErColMissing[playerid] = CreatePlayerObject(playerid, 32766, 2620.0, -1675.0, 35.0, 0.0, 0.0, 0.0, 200.0);
        SetPlayerPos(playerid, 2600.0, -1675.0, 37.0);
        SetPlayerFacingAngle(playerid, 0.0);
        SetPlayerCameraPos(playerid, 2600.0, -1684.0, 40.0);
        SetPlayerCameraLookAt(playerid, 2600.0, -1675.0, 36.5, CAMERA_CUT);
        printf("[ernative] %s floor=%d wall=%d missing=%d models=3095,3055,32766", name, gErColNative[playerid], gErColWall[playerid], gErColMissing[playerid]);
    }
    else if(strcmp("/ernativefloor", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerPos(playerid, 2600.0, -1675.0, 37.0);
        SetPlayerFacingAngle(playerid, 0.0);
        SetPlayerCameraPos(playerid, 2600.0, -1684.0, 40.0);
        SetPlayerCameraLookAt(playerid, 2600.0, -1675.0, 36.5, CAMERA_CUT);
        printf("[ernativefloor] %s", name);
    }
    else if(strcmp("/ernativecamera", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerCameraPos(playerid, 2600.0, -1684.0, 40.0);
        SetPlayerCameraLookAt(playerid, 2600.0, -1675.0, 36.5, CAMERA_CUT);
        printf("[ernativecamera] %s", name);
    }
    else if(strcmp("/ernativewalloff", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gErColWall[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErColWall[playerid]);
        gErColWall[playerid] = INVALID_OBJECT_ID;
        printf("[ernativewalloff] %s", name);
    }
    else if(strcmp("/ernativemove", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        MovePlayerObject(playerid, gErColNative[playerid], 2604.0, -1675.0, 35.0, 2.0);
        printf("[ernativemove] %s target=2604,-1675,35 speed=2", name);
    }
    else if(strcmp("/ernativestop", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        StopPlayerObject(playerid, gErColNative[playerid]);
        printf("[ernativestop] %s", name);
    }
    else if(strcmp("/ernativepose", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        SetPlayerObjectPos(playerid, gErColNative[playerid], 2604.0, -1675.0, 35.0);
        SetPlayerObjectRot(playerid, gErColNative[playerid], 0.0, 90.0, 0.0);
        printf("[ernativepose] %s position=2604,-1675,35 rotation=0,90,0", name);
    }
    else if(strcmp("/ernativeclear", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ErClearCollision(playerid);
        printf("[ernativeclear] %s", name);
    }
    else if(strcmp("/ercol", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        ErClearCollision(playerid);
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        // Native skip COL: top at 35 + 1.152859. Addon wall027 rotates to a floor.
        gErColNative[playerid] = CreatePlayerObject(playerid, 1365, 2495.0, -1675.0, 35.0, 0.0, 0.0, 0.0, 200.0);
        gErColAddon[playerid] = CreatePlayerObject(playerid, 19379, 2510.0, -1675.0, 35.0, 0.0, 90.0, 0.0, 200.0);
        gErColWall[playerid] = CreatePlayerObject(playerid, 19353, 2510.0, -1673.0, 36.75, 0.0, 0.0, 90.0, 200.0);
        // Missing catalog control: a visible placeholder must not become a solid box.
        gErColMissing[playerid] = CreatePlayerObject(playerid, 32766, 2525.0, -1675.0, 35.0, 0.0, 0.0, 0.0, 200.0);
        SetPlayerPos(playerid, 2495.0, -1675.0, 37.3);
        SetPlayerCameraPos(playerid, 2495.0, -1684.0, 39.0);
        SetPlayerCameraLookAt(playerid, 2495.0, -1673.0, 36.0);
        printf("[ercol] %s native=%d addon=%d wall=%d missing=%d", name, gErColNative[playerid], gErColAddon[playerid], gErColWall[playerid], gErColMissing[playerid]);
    }
    else if(strcmp("/ercoladdon", cmdtext, true) == 0)
    {
        SetPlayerPos(playerid, 2510.0, -1675.0, 36.3);
        SetPlayerCameraPos(playerid, 2510.0, -1683.0, 39.0);
        SetPlayerCameraLookAt(playerid, 2510.0, -1672.0, 36.0);
        printf("[ercoladdon] %d", playerid);
    }
    else if(strcmp("/ercolwalloff", cmdtext, true) == 0)
    {
        if(gErColWall[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErColWall[playerid]);
        gErColWall[playerid] = INVALID_OBJECT_ID;
        printf("[ercolwalloff] %d", playerid);
    }
    else if(strcmp("/ercolmove", cmdtext, true) == 0)
    {
        MovePlayerObject(playerid, gErColNative[playerid], 2499.0, -1675.0, 35.0, 2.0);
        printf("[ercolmove] %d speed=2 target=2499,-1675,35", playerid);
    }
    else if(strcmp("/ercolstop", cmdtext, true) == 0)
    {
        StopPlayerObject(playerid, gErColNative[playerid]);
        printf("[ercolstop] %d", playerid);
    }
    else if(strcmp("/ercolset", cmdtext, true) == 0)
    {
        SetPlayerObjectPos(playerid, gErColNative[playerid], 2501.0, -1675.0, 35.0);
        SetPlayerObjectRot(playerid, gErColNative[playerid], 0.0, 0.0, 90.0);
        printf("[ercolset] %d position=2501,-1675,35 rotation=0,0,90", playerid);
    }
    else if(strcmp("/ercolclear", cmdtext, true) == 0)
    {
        ErClearCollision(playerid);
        printf("[ercolclear] %d", playerid);
    }
    else if(strcmp("/eraddonped", cmdtext, true) == 0)
    {
        if(gErAddonActor[playerid] != INVALID_ACTOR_ID) DestroyActor(gErAddonActor[playerid]);
        gErAddonActor[playerid] = CreateActor(300, 2513.0, -1675.0, 36.03, 180.0);
        printf("[eraddonped] %d actor=%d skin=300", playerid, gErAddonActor[playerid]);
    }
    else if(strcmp("/errmstart", cmdtext, true) == 0)
    {
        DestroyPlayerVehicle(playerid);
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerPos(playerid, 2491.8984375, -1686.1015625, 13.5);
        SetPlayerCameraPos(playerid, 2491.8984375, -1680.0, 16.0);
        SetPlayerCameraLookAt(playerid, 2491.8984375, -1690.0, 13.5);
        printf("[errmstart] %d", playerid);
    }
    else if(strcmp("/errmfence", cmdtext, true) == 0)
    {
        RemoveBuildingForPlayer(playerid, 1410, 2491.8984375, -1688.1015625, 13.28125, 0.1);
        printf("[errmfence] %d model=1410 radius=0.1", playerid);
    }
    else if(strcmp("/errmwild", cmdtext, true) == 0)
    {
        RemoveBuildingForPlayer(playerid, -1, 2487.3984375, -1688.1015625, 13.28125, 0.1);
        printf("[errmwild] %d model=-1 radius=0.1", playerid);
    }
    else if(strcmp("/erint5", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        DestroyPlayerVehicle(playerid); // disable derby OnPlayerStateChange auto-reseat first
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 5);
        SetPlayerPos(playerid, 372.35, -131.65, 1001.5);
        SetCameraBehindPlayer(playerid);
        printf("[erint] %s interior=5 position=372.35,-131.65,1001.5", name);
    }
    else if(strcmp("/erint0", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        DestroyPlayerVehicle(playerid); // disable derby OnPlayerStateChange auto-reseat first
        RemovePlayerFromVehicle(playerid);
        SetPlayerInterior(playerid, 0);
        SetPlayerPos(playerid, 2495.0, -1675.0, 13.4);
        SetCameraBehindPlayer(playerid);
        printf("[erint] %s interior=0 position=2495,-1675,13.4", name);
    }
    else if(strcmp("/ermatcam", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        SetPlayerCameraPos(playerid, x + 1.5, y - 7.0, z + 1.0);
        SetPlayerCameraLookAt(playerid, x + 1.5, y + 4.0, z + 0.8);
        printf("[ermatcam] %s", name);
    }
    else if(strcmp("/objmatnative", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        if(gErMaterialPlayer[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErMaterialPlayer[playerid]);
        if(gErMaterialBaseline[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErMaterialBaseline[playerid]);
        if(gErMaterialGlobal[playerid] != INVALID_OBJECT_ID) DestroyObject(gErMaterialGlobal[playerid]);
        // Native two-material door: slot 0 chrome fittings, slot 1 broad wood face.
        // Compare a red player-object RPC84, an untouched clone, and green global
        // object restream (the latter arrives with sparse slot 1 in RPC44).
        gErMaterialPlayer[playerid] = CreatePlayerObject(playerid, 1502, x - 2.0, y + 4.0, z - 1.0, 0.0, 0.0, 0.0, 100.0);
        gErMaterialBaseline[playerid] = CreatePlayerObject(playerid, 1502, x + 0.5, y + 4.0, z - 1.0, 0.0, 0.0, 0.0, 100.0);
        gErMaterialGlobal[playerid] = CreateObject(1502, x + 3.0, y + 4.0, z - 1.0, 0.0, 0.0, 0.0, 100.0);
        SetPlayerObjectMaterial(playerid, gErMaterialPlayer[playerid], 1, 1502, "int_doors", "CJ_WOODDOOR5", 0xFFFF0000);
        SetObjectMaterial(gErMaterialGlobal[playerid], 1, 1502, "int_doors", "CJ_WOODDOOR5", 0xFF00FF00);
        printf("[ermat] %s player=%d baseline=%d global=%d model=1502 slot=1 texture=CJ_WOODDOOR5", name, gErMaterialPlayer[playerid], gErMaterialBaseline[playerid], gErMaterialGlobal[playerid]);
    }
    else if(strcmp("/objtext", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gErMaterialPlayer[playerid] == INVALID_OBJECT_ID) return SendClientMessage(playerid, COLOR_WHITE, "Use /objmatnative first");
        SetPlayerObjectMaterialText(playerid, gErMaterialPlayer[playerid], "SA-MP\nMATERIAL TEXT", 1, OBJECT_MATERIAL_SIZE_512x256, "Arial", 48, true, 0xFFFFFFFF, 0xFF102050, OBJECT_MATERIAL_TEXT_ALIGN_CENTER);
        printf("[ermattext] %s object=%d slot=1 size=130 text=SA-MP/MATERIAL_TEXT", name, gErMaterialPlayer[playerid]);
    }
    else if(strcmp("/objmath", cmdtext, true) == 0)
    {
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        if(gErMaterialPlayer[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErMaterialPlayer[playerid]);
        if(gErMaterialBaseline[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErMaterialBaseline[playerid]);
        if(gErMaterialGlobal[playerid] != INVALID_OBJECT_ID) DestroyObject(gErMaterialGlobal[playerid]);
        gErMaterialPlayer[playerid] = INVALID_OBJECT_ID;
        gErMaterialBaseline[playerid] = INVALID_OBJECT_ID;
        gErMaterialGlobal[playerid] = INVALID_OBJECT_ID;
        printf("[ermath] %s cleared", name);
    }
    else if(strcmp("/objmat", cmdtext, true) == 0)
    {
        // CreatePlayerObject (RPC 44) + SetPlayerObjectMaterial -> RPC 84 (a GLOBAL
        // SetObjectMaterial re-creates the object with the material inside the
        // CreateObject instead — open.mp object.cpp restream — so the player
        // object is the only path that produces RPC 84).
        new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, obj;
        GetPlayerName(playerid, name, sizeof(name));
        GetPlayerPos(playerid, x, y, z);
        obj = CreatePlayerObject(playerid, 19353, x, y + 4.0, z, 0.0, 0.0, 0.0, 100.0);
        SetPlayerObjectMaterial(playerid, obj, 0, 19297, "matlights", "invisible", 0xFFFF0000);
        printf("[rpc] objmat %s object=%d material=0 model=19297 txd=matlights texture=invisible", name, obj);
    }
    else
    {
        SendClientMessage(playerid, COLOR_WHITE, "Unknown command - Available commands:");
        SendClientMessage(playerid, COLOR_WHITE, "/kill - Commit not living");
        SendClientMessage(playerid, COLOR_WHITE, "/label /labelp /labelh - 3D labels (static, attached, hide)");
        SendClientMessage(playerid, COLOR_WHITE, "/gz /gzh - Gang zones (one flashing) + hide");
        SendClientMessage(playerid, COLOR_WHITE, "/cp /racecp /cpoff - Checkpoints + race + disable");
        SendClientMessage(playerid, COLOR_WHITE, "/icon /iconh - Show/hide radar map icon");
        SendClientMessage(playerid, COLOR_WHITE, "/vitals <health> <armour> - Set HUD vitals");
        SendClientMessage(playerid, COLOR_WHITE, "/dlg - Show the dialog proof (list)");
        SendClientMessage(playerid, COLOR_WHITE, "/dlgi - Show the dialog proof (input)");
        SendClientMessage(playerid, COLOR_WHITE, "/cash <amount> - GivePlayerMoney proof (negative works)");
        SendClientMessage(playerid, COLOR_WHITE, "/cashr - ResetPlayerMoney proof");
        SendClientMessage(playerid, COLOR_WHITE, "/cashcheck - Print the server's money view");
        SendClientMessage(playerid, COLOR_WHITE, "/pickups - Spawn the pickup proof set on you");
        SendClientMessage(playerid, COLOR_WHITE, "/td /td2 /tds /tdh - Textdraw proof (show, box, setstring, hide)");
        SendClientMessage(playerid, COLOR_WHITE, "/weather <0-45> - Server weather (RPC 152)");
        SendClientMessage(playerid, COLOR_WHITE, "/wtime <0-23> - Server world time (RPC 94)");
        SendClientMessage(playerid, COLOR_WHITE, "/int [id] - Ganton teleport + interior change (RPC 156 + 12)");
        SendClientMessage(playerid, COLOR_WHITE, "/gt /snd /cam /caminterp /camoff /freeze /unfreeze /face /vel - M5-10 effects");
        SendClientMessage(playerid, COLOR_WHITE, "/ammo /armed /resetw /wanted /drunk /drunkcheck /team /rename /vw /bounds /clock");
        SendClientMessage(playerid, COLOR_WHITE, "/bubble /anim /animclear /stream /streamoff /spec /specoff /spawninfo /forceclass");
        SendClientMessage(playerid, COLOR_WHITE, "/deathmsg /mypos /angle - oracles");
        SendClientMessage(playerid, COLOR_WHITE, "/state /vhp /vpos /vang /vvel /vparams /vplate /vdmg /vkill /vint /vmod - M5-10 vehicle RPCs");
        SendClientMessage(playerid, COLOR_WHITE, "/ercol /ercoladdon /ercolmove /ercolstop /ercolset /ercolwalloff /ercolclear /eraddonped /errmstart /errmfence /errmwild");
        SendClientMessage(playerid, COLOR_WHITE, "/erint5 /erint0 /objmatnative /objtext /objmath - Engine readiness proofs");
        SendClientMessage(playerid, COLOR_WHITE, "/actor /actorpos /actorhp /actoranim /actorh /boom /rmbuilding /attach /objmat - M5-10 world");
    }
    return 1;
}

public OnPlayerPickUpPickup(playerid, pickupid)
{
    // M5 pickup proof oracle: log EVERY pickup, apply the scripted effect for
    // the /pickups set. The pickup id here is the SERVER pool id (what pawn
    // sees); the client's RPC 131 carries its own client-mapped id, which the
    // server translates before dispatching this callback.
    new model = -1;
    for(new i = 0; i < PICKUP_PROOF_COUNT; i++)
    {
        if(gProofPickupID[i] == pickupid)
        {
            model = gProofPickupModel[i];
            break;
        }
    }
    printf("[pick] player=%d pickup=%d model=%d", playerid, pickupid, model);
    switch(model)
    {
        case 1240: SetPlayerHealth(playerid, 42.0);                  // RPC 14 absolute
        case 1242: SetPlayerArmour(playerid, 77.0);                  // RPC 66 absolute
        case 1212: GivePlayerMoney(playerid, 500);                   // RPC 18 (proven flow)
        case 348: GivePlayerWeapon(playerid, WEAPON_DEAGLE, 123);    // RPC 22 {Weapon, Ammo}
    }
    if(model != -1)
    {
        // Scripted pickups are destroyed by the script (type-2 disappearance is a
        // CLIENT-side behaviour — the server never sends RPC 63 on its own). The
        // destroy is the deterministic pickupDestroy oracle for pickup-proof.ts.
        DestroyPickup(pickupid);
        for(new i = 0; i < PICKUP_PROOF_COUNT; i++)
        {
            if(gProofPickupID[i] == pickupid)
            {
                gProofPickupID[i] = PICKUP_PROOF_INVALID;
            }
        }
    }
    return 1;
}

public OnDialogResponse(playerid, dialogid, response, listitem, inputtext[])
{
    if(dialogid >= 9810 && dialogid <= 9817)
    {
        printf("[rproof-response] player=%d id=%d resp=%d item=%d len=%d text=%s", playerid, dialogid, response, listitem, strlen(inputtext), inputtext);
    }
    if(dialogid >= 9800 && dialogid <= 9805)
    {
        printf("[cproof-response] player=%d id=%d resp=%d item=%d len=%d text=%s", playerid, dialogid, response, listitem, strlen(inputtext), inputtext);
    }
    printf("[dlg] id=%d resp=%d item=%d text=%s", dialogid, response, listitem, inputtext);
    return 0;
}

public OnPlayerEnterCheckpoint(playerid)
{
    // M5-8 oracle: entry detection is SERVER-side (the checkpoints component
    // polls the player's synced position against the radius) — this firing
    // with our client proves nothing client-side was ever required.
    printf("[cpenter] %d", playerid);
    return 1;
}

public OnPlayerLeaveCheckpoint(playerid)
{
    printf("[cpleave] %d", playerid);
    return 1;
}

public OnPlayerEnterRaceCheckpoint(playerid)
{
    printf("[racpenter] %d", playerid);
    return 1;
}

public DerbyBoundsTimer()
{
    for(new i = 0, len = MAX_PLAYERS, Float:z; i <= len; i++)
    {
        if(!IsPlayerConnected(i))
        {
            continue;			
        }

        if(gPlayerVehicleID[i] == INVALID_VEHICLE_ID)
        {
            continue;
        }

        if(!GetPlayerPos(i, z, z, z)) // IsPlayerConnected (check if the player is valid) + get z pos
        {
            continue;
        }

        if(z > DERBY_MIN_Z)
        {
            continue;
        }

        SetVehicleHealth(gPlayerVehicleID[i], -1.0);
    }
    return true;
}

public DerbyChangeSpawnVehicleTimer()
{
    new
        string[64],
        rand = -1
    ;
    // Randomly select a new spawn vehicle, excluding the current one
    while(rand == -1 || gDerbySpawnVehicleID == gDerbyVehicleData[rand][E_DERBY_VEHICLE_DATA_MODELID])
    {
        rand = random(sizeof gDerbyVehicleData);
    }
    format(string, sizeof(string), "vehicle change!~n~%s", gDerbyVehicleData[rand][E_DERBY_VEHICLE_DATA_NAME]);
    GameTextForAll(string, 5000, 6);

    gDerbySpawnVehicleID = gDerbyVehicleData[rand][E_DERBY_VEHICLE_DATA_MODELID];
    return true;
}

DestroyPlayerVehicle(playerid)
{
    if(gPlayerVehicleID[playerid] == INVALID_VEHICLE_ID)
    {
        return false;
    }
    DestroyVehicle(gPlayerVehicleID[playerid]);

    gPlayerVehicleID[playerid] = INVALID_VEHICLE_ID;
    return true;
}

// Player-object resources are per connection, including proof retries and teardown.
ErClearCollision(playerid)
{
    if(gErColNative[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErColNative[playerid]);
    if(gErColAddon[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErColAddon[playerid]);
    if(gErColWall[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErColWall[playerid]);
    if(gErColMissing[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gErColMissing[playerid]);
    gErColNative[playerid] = INVALID_OBJECT_ID;
    gErColAddon[playerid] = INVALID_OBJECT_ID;
    gErColWall[playerid] = INVALID_OBJECT_ID;
    gErColMissing[playerid] = INVALID_OBJECT_ID;
}

ErSetProofBones(playerid)
{
    SetPlayerAttachedObject(playerid, 8, 18636, 2, 0.07, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0, 0);
    SetPlayerAttachedObject(playerid, 9, 18635, 6, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.2, 1.2, 1.2, 0xFFFF0000, 0);
}
ErAttachmentPeer()
{
    new name[MAX_PLAYER_NAME + 1];
    for(new i = 0; i < MAX_PLAYERS; i++)
    {
        if(!IsPlayerConnected(i)) continue;
        GetPlayerName(i, name, sizeof(name));
        if(strfind(name, "erbonepeer", true) == 0) return i;
    }
    return INVALID_PLAYER_ID;
}
ErClearAttachmentProof(playerid)
{
    if(gEr7Nested[playerid] != INVALID_OBJECT_ID) DestroyObject(gEr7Nested[playerid]);
    if(gEr7Child[playerid] != INVALID_OBJECT_ID) DestroyObject(gEr7Child[playerid]);
    if(gEr7Fixed[playerid] != INVALID_OBJECT_ID) DestroyObject(gEr7Fixed[playerid]);
    if(gEr7Parent[playerid] != INVALID_OBJECT_ID) DestroyObject(gEr7Parent[playerid]);
    if(gEr7VehicleObject[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gEr7VehicleObject[playerid]);
    if(gEr7PlayerObject[playerid] != INVALID_OBJECT_ID) DestroyPlayerObject(playerid, gEr7PlayerObject[playerid]);
    if(gEr7Vehicle[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gEr7Vehicle[playerid]);
    gEr7Nested[playerid] = INVALID_OBJECT_ID;
    gEr7Child[playerid] = INVALID_OBJECT_ID;
    gEr7Fixed[playerid] = INVALID_OBJECT_ID;
    gEr7Parent[playerid] = INVALID_OBJECT_ID;
    gEr7VehicleObject[playerid] = INVALID_OBJECT_ID;
    gEr7PlayerObject[playerid] = INVALID_OBJECT_ID;
    gEr7Vehicle[playerid] = INVALID_VEHICLE_ID;
}

// Real OnPlayerUpdate while DRIVER proves ordinary packet200 reaches the existing server.
public OnPlayerUpdate(playerid)
{
    if(gPmTrace[playerid] > 0)
    {
        switch(GetPlayerState(playerid))
        {
            case PLAYER_STATE_DRIVER: gPmDriverUpdates[playerid]++;
            case PLAYER_STATE_PASSENGER: gPmPassengerUpdates[playerid]++;
            case PLAYER_STATE_ONFOOT: gPmFootUpdates[playerid]++;
        }
        if(gPmTrace[playerid] % 10 == 1) PassengerMotionLog(playerid, "received-sync");
        if(++gPmTrace[playerid] > 250) gPmTrace[playerid] = 0;
    }
    if(gPlayTrace[playerid] > 0)
    {
        if(gPlayTrace[playerid] % 10 == 1) PlayProofLog(playerid, gPlayTraceTag[playerid]);
        if(++gPlayTrace[playerid] > 250) gPlayTrace[playerid] = 0;
    }
    if(gColdProofActive[playerid] && GetPlayerState(playerid) == PLAYER_STATE_ONFOOT) gColdProofUpdates[playerid]++;
    if(gFallProof[playerid] && GetPlayerState(playerid) == PLAYER_STATE_ONFOOT)
    {
        gFallProofUpdates[playerid]++;
        if(gFallProofUpdates[playerid] == 1 || (gFallProofUpdates[playerid] % 50 == 0 && gFallProofUpdates[playerid] <= 1000))
        {
            new name[MAX_PLAYER_NAME + 1], Float:x, Float:y, Float:z, Float:health, Float:armour;
            GetPlayerName(playerid, name, sizeof(name));
            GetPlayerPos(playerid, x, y, z);
            GetPlayerHealth(playerid, health);
            GetPlayerArmour(playerid, armour);
            printf("[fallproofsync] %s player=%d count=%d pos=%.5f,%.5f,%.5f health=%.5f armour=%.5f", name, playerid, gFallProofUpdates[playerid], x, y, z, health, armour);
        }
    }
    if(gRiderWaterProof[playerid] && GetPlayerState(playerid) == PLAYER_STATE_ONFOOT)
    {
        gRiderWaterFootUpdates[playerid]++;
        if(gRiderWaterFootUpdates[playerid] == 1 || (gRiderWaterFootUpdates[playerid] % 50 == 0 && gRiderWaterFootUpdates[playerid] <= 2000))
        {
            new Float:x, Float:y, Float:z, Float:health;
            GetPlayerPos(playerid, x, y, z);
            GetPlayerHealth(playerid, health);
            printf("[vwatersync] %d state=1 count=%d pos=%.5f,%.5f,%.5f health=%.2f", playerid, gRiderWaterFootUpdates[playerid], x, y, z, health);
        }
    }
    if(gVehicleProof[playerid] != INVALID_VEHICLE_ID && GetPlayerState(playerid) == PLAYER_STATE_DRIVER)
    {
        gVehicleProofUpdates[playerid]++;
        if(gVehicleProofUpdates[playerid] == 1 || gVehicleProofUpdates[playerid] % 50 == 0)
        {
            new Float:x, Float:y, Float:z;
            GetVehiclePos(gVehicleProof[playerid], x, y, z);
            printf("[vproofsync] %d vehicle=%d model=%d count=%d pos=%.5f,%.5f,%.5f", playerid, gVehicleProof[playerid], GetVehicleModel(gVehicleProof[playerid]), gVehicleProofUpdates[playerid], x, y, z);
        }
    }
    return 1;
}
ClearVehicleProof(playerid)
{
    if(gVehicleProofWall[playerid] != INVALID_OBJECT_ID) DestroyObject(gVehicleProofWall[playerid]);
    gVehicleProofWall[playerid] = INVALID_OBJECT_ID;
    gRiderWaterProof[playerid] = false;
    gRiderWaterFootUpdates[playerid] = 0;
    if(gVehicleProof[playerid] != INVALID_VEHICLE_ID)
    {
        DestroyVehicle(gVehicleProof[playerid]);
        printf("[vproofclear] %d vehicle=%d syncs=%d", playerid, gVehicleProof[playerid], gVehicleProofUpdates[playerid]);
    }
    gVehicleProof[playerid] = INVALID_VEHICLE_ID;
    gVehicleProofUpdates[playerid] = 0;
}

WeaponSkillPeer()
{
    new name[MAX_PLAYER_NAME + 1];
    for(new i = 0; i < MAX_PLAYERS; i++)
    {
        if(!IsPlayerConnected(i)) continue;
        GetPlayerName(i, name, sizeof(name));
        if(strfind(name, "wskillpeer", true) == 0) return i;
    }
    return INVALID_PLAYER_ID;
}

ClearColdProof(playerid)
{
    if(gColdProofFloor[playerid] != INVALID_OBJECT_ID)
    {
        DestroyPlayerObject(playerid, gColdProofFloor[playerid]);
        new name[MAX_PLAYER_NAME + 1];
        GetPlayerName(playerid, name, sizeof(name));
        printf("[coldproofclear] %s seq=%d object=%d model=%d", name, gColdProofSequence[playerid], gColdProofFloor[playerid], gColdProofModel[playerid]);
    }
    gColdProofFloor[playerid] = INVALID_OBJECT_ID;
}

// Native getters independently observe the existing server's normal sync interpretation.
PlayProofLog(playerid, const tag[])
{
    new Float:x, Float:y, Float:z, Float:vx, Float:vy, Float:vz, KEY:keys, updown, leftright;
    GetPlayerPos(playerid, x, y, z);
    GetPlayerVelocity(playerid, vx, vy, vz);
    GetPlayerKeys(playerid, keys, updown, leftright);
    printf("[playcheck] player=%d tag=%s state=%d weapon=%d ammo=%d keys=%d ud=%d lr=%d pos=%.5f,%.5f,%.5f velocity=%.5f,%.5f,%.5f", playerid, tag, _:GetPlayerState(playerid), _:GetPlayerWeapon(playerid), GetPlayerAmmo(playerid), _:keys, updown, leftright, x, y, z, vx, vy, vz);
    if(gPlayBlock[playerid] != INVALID_VEHICLE_ID)
    {
        GetVehiclePos(gPlayBlock[playerid], x, y, z);
        printf("[playblock] player=%d vehicle=%d model=%d pos=%.5f,%.5f,%.5f", playerid, gPlayBlock[playerid], GetVehicleModel(gPlayBlock[playerid]), x, y, z);
    }
    return 1;
}
ClearPlayProof(playerid)
{
    RemovePlayerFromVehicle(playerid);
    if(gPlayWall[playerid] != INVALID_OBJECT_ID) DestroyObject(gPlayWall[playerid]);
    gPlayWall[playerid] = INVALID_OBJECT_ID;
    if(gPlayBlock[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gPlayBlock[playerid]);
    if(gPlayCar[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gPlayCar[playerid]);
    gPlayBlock[playerid] = INVALID_VEHICLE_ID;
    gPlayCar[playerid] = INVALID_VEHICLE_ID;
    gPlayTrace[playerid] = 0;
}


public OnPlayerWeaponShot(playerid, WEAPON:weaponid, BULLET_HIT_TYPE:hittype, hitid, Float:fX, Float:fY, Float:fZ)
{
    if(gVcActive[playerid]) printf("[vcshot] player=%d weapon=%d type=%d hit=%d offset=%.5f,%.5f,%.5f", playerid, _:weaponid, _:hittype, hitid, fX, fY, fZ);
    if(gSdActive[playerid]) SteeringShotLog(playerid, _:weaponid, _:hittype, hitid, fX, fY, fZ);
    return gVcBlocked[playerid] ? 0 : 1;
}

// Server view of one shot for the steering/free-aim gate: last-shot vectors (origin/hit), the 203 camera front, keys incl. steering axis, car pose.
SteeringShotLog(playerid, weapon, hittype, hitid, Float:offX, Float:offY, Float:offZ)
{
    new vehicle = GetPlayerVehicleID(playerid);
    new Float:ox, Float:oy, Float:oz, Float:hx, Float:hy, Float:hz, Float:cfx, Float:cfy, Float:cfz, Float:cpx, Float:cpy, Float:cpz;
    new Float:x, Float:y, Float:z, Float:qw, Float:qx, Float:qy, Float:qz, Float:vx, Float:vy, Float:vz;
    new KEY:keys, updown, leftright;
    GetPlayerLastShotVectors(playerid, ox, oy, oz, hx, hy, hz);
    GetPlayerCameraFrontVector(playerid, cfx, cfy, cfz);
    GetPlayerCameraPos(playerid, cpx, cpy, cpz);
    GetPlayerKeys(playerid, keys, updown, leftright);
    if(vehicle != 0 && vehicle != INVALID_VEHICLE_ID)
    {
        GetVehiclePos(vehicle, x, y, z);
        GetVehicleRotationQuat(vehicle, qw, qx, qy, qz);
        GetVehicleVelocity(vehicle, vx, vy, vz);
    }
    printf("[sdshot] player=%d weapon=%d type=%d hit=%d state=%d vehicle=%d seat=%d origin=%.5f,%.5f,%.5f hitpos=%.5f,%.5f,%.5f offset=%.5f,%.5f,%.5f camfront=%.5f,%.5f,%.5f campos=%.5f,%.5f,%.5f cammode=%d keys=%d ud=%d lr=%d car=%.5f,%.5f,%.5f quat=%.5f,%.5f,%.5f,%.5f velocity=%.5f,%.5f,%.5f", playerid, weapon, hittype, hitid, _:GetPlayerState(playerid), vehicle, GetPlayerVehicleSeat(playerid), ox, oy, oz, hx, hy, hz, offX, offY, offZ, cfx, cfy, cfz, cpx, cpy, cpz, _:GetPlayerCameraMode(playerid), _:keys, updown, leftright, x, y, z, qw, qx, qy, qz, vx, vy, vz);
    return 1;
}

ClearVehicleCombatProof(playerid)
{
    if(gVcVehicle[playerid] != INVALID_VEHICLE_ID) DestroyVehicle(gVcVehicle[playerid]);
    gVcVehicle[playerid] = INVALID_VEHICLE_ID;
    gVcActive[playerid] = false;
    gVcBlocked[playerid] = false;
}

// Independent server state after normal200/211; no artificial pose or packet injection.
PassengerMotionLog(playerid, const tag[])
{
    new vehicle = GetPlayerVehicleID(playerid), Float:px, Float:py, Float:pz, Float:health, Float:armour;
    new Float:x, Float:y, Float:z, Float:qw, Float:qx, Float:qy, Float:qz, Float:vx, Float:vy, Float:vz;
    new KEY:keys, updown, leftright;
    GetPlayerPos(playerid, px, py, pz);
    GetPlayerHealth(playerid, health);
    GetPlayerArmour(playerid, armour);
    GetPlayerKeys(playerid, keys, updown, leftright);
    if(vehicle != 0 && vehicle != INVALID_VEHICLE_ID)
    {
        GetVehiclePos(vehicle, x, y, z);
        GetVehicleRotationQuat(vehicle, qw, qx, qy, qz);
        GetVehicleVelocity(vehicle, vx, vy, vz);
    }
    printf("[pmcheck] player=%d tag=%s state=%d vehicle=%d seat=%d interior=%d pos=%.5f,%.5f,%.5f car=%.5f,%.5f,%.5f quat=%.5f,%.5f,%.5f,%.5f velocity=%.5f,%.5f,%.5f keys=%d ud=%d lr=%d updates=%d,%d,%d health=%.5f armour=%.5f aimMode=%d weapon=%d ammo=%d", playerid, tag, _:GetPlayerState(playerid), vehicle, GetPlayerVehicleSeat(playerid), GetPlayerInterior(playerid), px, py, pz, x, y, z, qw, qx, qy, qz, vx, vy, vz, _:keys, updown, leftright, gPmDriverUpdates[playerid], gPmPassengerUpdates[playerid], gPmFootUpdates[playerid], health, armour, _:GetPlayerCameraMode(playerid), _:GetPlayerWeapon(playerid), GetPlayerAmmo(playerid));
}

// Real RPC15 reenable while the browser keeps Enter physically held, without chat key-up.
public DcUnfreezeAfterHold(playerid, generation)
{
    if(!IsPlayerConnected(playerid) || gDcFreezeGeneration[playerid] != generation) return 1;
    TogglePlayerControllable(playerid, true);
    printf("[dcunfreezehold] player=%d generation=%d", playerid, generation);
    return 1;
}

VehicleParameterLog(playerid, const tag[])
{
    new vehicle = gVcVehicle[playerid];
    if(vehicle == INVALID_VEHICLE_ID) return 1;
    new VEHICLE_PARAMS:engine, VEHICLE_PARAMS:lights, VEHICLE_PARAMS:alarm, VEHICLE_PARAMS:doors, VEHICLE_PARAMS:bonnet, VEHICLE_PARAMS:boot, VEHICLE_PARAMS:objective;
    GetVehicleParamsEx(vehicle, engine, lights, alarm, doors, bonnet, boot, objective);
    printf("[vpcheck] player=%d tag=%s vehicle=%d model=%d engine=%d lights=%d alarm=%d doors=%d bonnet=%d boot=%d objective=%d state=%d seat=%d", playerid, tag, vehicle, GetVehicleModel(vehicle), _:engine, _:lights, _:alarm, _:doors, _:bonnet, _:boot, _:objective, _:GetPlayerState(playerid), GetPlayerVehicleSeat(playerid));
    return 1;
}

// Actual native RPC14/66 or RPC71+12 while the renderer is hidden. Same life/generation cancellation as timed RPC15.
public IsHiddenAction(playerid, generation, action)
{
    if(!IsPlayerConnected(playerid) || gDcFreezeGeneration[playerid] != generation) return 1;
    if(action == 1)
    {
        new Float:health, Float:armour;
        SetPlayerHealth(playerid, 67.0);
        SetPlayerArmour(playerid, 23.0);
        GetPlayerHealth(playerid, health);
        GetPlayerArmour(playerid, armour);
        printf("[isvitals] player=%d generation=%d health=%.5f armour=%.5f state=%d seat=%d", playerid, generation, health, armour, _:GetPlayerState(playerid), GetPlayerVehicleSeat(playerid));
    }
    else if(action == 2)
    {
        new Float:x, Float:y, Float:z;
        RemovePlayerFromVehicle(playerid);
        SetPlayerPos(playerid, 2450.0, -1660.0, 13.3);
        SetCameraBehindPlayer(playerid);
        GetPlayerPos(playerid, x, y, z);
        printf("[isremove] player=%d generation=%d pos=%.5f,%.5f,%.5f state=%d seat=%d", playerid, generation, x, y, z, _:GetPlayerState(playerid), GetPlayerVehicleSeat(playerid));
    }
    PassengerMotionLog(playerid, "hidden-native-action-applied");
    return 1;
}
