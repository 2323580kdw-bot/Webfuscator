cmake_minimum_required(VERSION 3.20)

project(WebfuscatorLuauCore LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Luau's parser uses C++ exceptions for recoverable parse errors.
add_compile_options(-fexceptions)

# Build only the official Luau parser/AST library. Runtime, CLI, type-checker,
# and script execution targets are not part of this browser module.
set(LUAU_BUILD_CLI OFF CACHE BOOL "" FORCE)
set(LUAU_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LUAU_BUILD_WEB OFF CACHE BOOL "" FORCE)

set(LUAU_SOURCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../vendor/luau")
if(NOT EXISTS "${LUAU_SOURCE_DIR}/CMakeLists.txt")
  message(FATAL_ERROR "Official Luau source checkout is missing at ${LUAU_SOURCE_DIR}")
endif()

add_subdirectory(
  "${LUAU_SOURCE_DIR}"
  "${CMAKE_CURRENT_BINARY_DIR}/official-luau"
  EXCLUDE_FROM_ALL
)

add_executable(luau_core luau_parser_bridge.cpp)
target_compile_features(luau_core PRIVATE cxx_std_17)
target_compile_options(luau_core PRIVATE -fexceptions)
target_link_libraries(luau_core PRIVATE Luau.Ast)

target_link_options(luau_core PRIVATE
  -fexceptions
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=createLuauCore
  -sENVIRONMENT=web,worker,node
  -sALLOW_MEMORY_GROWTH=1
  -sNO_ENTRY=1
  -sNO_EXIT_RUNTIME=1
  -sFILESYSTEM=0
  "-sEXPORTED_FUNCTIONS=['_parse_luau']"
  "-sEXPORTED_RUNTIME_METHODS=['ccall']"
)

set_target_properties(luau_core PROPERTIES SUFFIX ".js")
