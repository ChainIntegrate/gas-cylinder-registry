// SPDX-License-Identifier: LicenseRef-ChainIntegrate-All-Rights-Reserved
pragma solidity 0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev Test only: a contract account that, like a Universal Profile, validates signatures with ERC-1271
/// (here: signatures of one EOA controller) and announces the LSP0 interface. Accepts any token notification.
contract MockContractAccount {
    address public controller;

    constructor(address controller_) {
        controller = controller_;
    }

    /// @dev Its controller as its direct owner: version 2 of the register accepts its signatures as an
    /// administrator's (GasCylinderRegistryV2.isAdministrator).
    function owner() external view returns (address) {
        return controller;
    }

    /// @dev Its public profile (LSP3Profile), so that the pages can show its name: set by the tests.
    bytes public profile;

    function setProfile(bytes calldata value) external {
        profile = value;
    }

    function getData(bytes32 dataKey) external view returns (bytes memory) {
        return dataKey == 0x5ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5 ? profile : bytes("");
    }

    function isValidSignature(bytes32 hash, bytes memory signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err) = ECDSA.tryRecover(hash, signature);
        return err == ECDSA.RecoverError.NoError && recovered == controller ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    /// @dev ERC-165, and LSP0 (ERC725Account) as a Universal Profile answers it.
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 || interfaceId == 0x24871b3d;
    }
}
