//
// Copyright (C) Microsoft Corporation. All rights reserved.
//

#pragma once
#ifndef VIRTUALCAMERA_MEDIASOURCE_H
#define VIRTUALCAMERA_MEDIASOURCE_H

#include <initguid.h>

// {50AAB70E-38BA-403E-A55B-58F2BCABE4FB}
DEFINE_GUID(CLSID_VirtualCameraMediaSource ,
    0x50aab70e, 0x38ba, 0x403e, 0xa5, 0x5b, 0x58, 0xf2, 0xbc, 0xab, 0xe4, 0xfb);

// Retain the original color property for existing IKsControl clients.
static constexpr GUID PROPSETID_SIMPLEMEDIASOURCE_CUSTOMCONTROL =
{ 0xce2ef73, 0x4800, 0x4f53, { 0x9b, 0x8e, 0x8c, 0x6, 0x79, 0xf, 0xc0, 0xc7 } };
static constexpr ULONG KSPROPERTY_SIMPLEMEDIASOURCE_CUSTOMCONTROL_COLORING = 0;
static constexpr ULONG KSPROPERTY_SIMPLEMEDIASOURCE_CUSTOMCONTROL_COLORMODE_BLUE = 0x00000FF;

#endif
