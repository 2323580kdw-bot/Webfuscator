#![forbid(unsafe_code)]

use std::fmt;

pub const BYTECODE_VERSION: u16 = 1;

#[derive(Debug, Clone, PartialEq)]
pub enum Constant {
    Nil,
    Boolean(bool),
    Number(f64),
    String(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Instruction {
    LoadConst { dst: u16, constant: u32 },
    LoadNil { dst: u16 },
    Move { dst: u16, src: u16 },
    GetGlobal { dst: u16, name: u32 },
    SetGlobal { name: u32, src: u16 },
    GetTable { dst: u16, table: u16, key: u16 },
    SetTable { table: u16, key: u16, value: u16 },
    NewTable { dst: u16 },
    Add { dst: u16, left: u16, right: u16 },
    Sub { dst: u16, left: u16, right: u16 },
    Mul { dst: u16, left: u16, right: u16 },
    Div { dst: u16, left: u16, right: u16 },
    Mod { dst: u16, left: u16, right: u16 },
    Pow { dst: u16, left: u16, right: u16 },
    Neg { dst: u16, src: u16 },
    Not { dst: u16, src: u16 },
    Len { dst: u16, src: u16 },
    Equal { dst: u16, left: u16, right: u16 },
    LessThan { dst: u16, left: u16, right: u16 },
    Concat { dst: u16, left: u16, right: u16 },
    Jump { target: u32 },
    JumpIfFalse { condition: u16, target: u32 },
    Call { function: u16, first_arg: u16, arg_count: u16, first_result: u16, result_count: u16 },
    Return { first: u16, count: u16 },
    Vararg { first: u16, count: u16 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct FunctionProto {
    pub name: String,
    pub register_count: u16,
    pub parameter_count: u16,
    pub is_vararg: bool,
    pub constants: Vec<Constant>,
    pub instructions: Vec<Instruction>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Module {
    pub version: u16,
    pub entry: u32,
    pub functions: Vec<FunctionProto>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifyError {
    pub function: usize,
    pub instruction: Option<usize>,
    pub message: String,
}

impl fmt::Display for VerifyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.instruction {
            Some(pc) => write!(f, "function {} instruction {}: {}", self.function, pc, self.message),
            None => write!(f, "module: {}", self.message),
        }
    }
}

impl std::error::Error for VerifyError {}

fn fail(function: usize, instruction: Option<usize>, message: impl Into<String>) -> VerifyError {
    VerifyError { function, instruction, message: message.into() }
}

fn check_register(function: usize, pc: usize, register: u16, count: u16) -> Result<(), VerifyError> {
    if register >= count {
        return Err(fail(function, Some(pc), format!("register r{} is outside register_count {}", register, count)));
    }
    Ok(())
}

fn check_range(function: usize, pc: usize, first: u16, count: u16, registers: u16) -> Result<(), VerifyError> {
    let end = first as u32 + count as u32;
    if end > registers as u32 {
        return Err(fail(function, Some(pc), format!("register range r{}..{} exceeds register_count {}", first, end, registers)));
    }
    Ok(())
}

pub fn verify(module: &Module) -> Result<(), VerifyError> {
    if module.version != BYTECODE_VERSION {
        return Err(fail(0, None, format!("unsupported bytecode version {}", module.version)));
    }
    if module.functions.is_empty() || module.entry as usize >= module.functions.len() {
        return Err(fail(0, None, "entry function index is invalid"));
    }

    for (function_index, function) in module.functions.iter().enumerate() {
        if function.parameter_count > function.register_count {
            return Err(fail(function_index, None, "parameter_count exceeds register_count"));
        }
        if function.instructions.is_empty() {
            return Err(fail(function_index, None, "function has no instructions"));
        }

        for (pc, instruction) in function.instructions.iter().enumerate() {
            let reg = |r| check_register(function_index, pc, r, function.register_count);
            let range = |first, count| check_range(function_index, pc, first, count, function.register_count);
            match instruction {
                Instruction::LoadConst { dst, constant } => {
                    reg(*dst)?;
                    if *constant as usize >= function.constants.len() {
                        return Err(fail(function_index, Some(pc), format!("constant index {} is out of range", constant)));
                    }
                    if !matches!(function.constants[*constant as usize], Constant::String(_)) {
                        // All constant kinds are legal here; the match keeps the access bounds-checked.
                    }
                }
                Instruction::LoadNil { dst } | Instruction::NewTable { dst } => reg(*dst)?,
                Instruction::Move { dst, src }
                | Instruction::Neg { dst, src }
                | Instruction::Not { dst, src }
                | Instruction::Len { dst, src } => { reg(*dst)?; reg(*src)?; }
                Instruction::GetGlobal { dst, name } => {
                    reg(*dst)?;
                    if *name as usize >= function.constants.len() || !matches!(function.constants[*name as usize], Constant::String(_)) {
                        return Err(fail(function_index, Some(pc), "global name must reference a string constant"));
                    }
                }
                Instruction::SetGlobal { name, src } => {
                    reg(*src)?;
                    if *name as usize >= function.constants.len() || !matches!(function.constants[*name as usize], Constant::String(_)) {
                        return Err(fail(function_index, Some(pc), "global name must reference a string constant"));
                    }
                }
                Instruction::GetTable { dst, table, key } => { reg(*dst)?; reg(*table)?; reg(*key)?; }
                Instruction::SetTable { table, key, value } => { reg(*table)?; reg(*key)?; reg(*value)?; }
                Instruction::Add { dst, left, right }
                | Instruction::Sub { dst, left, right }
                | Instruction::Mul { dst, left, right }
                | Instruction::Div { dst, left, right }
                | Instruction::Mod { dst, left, right }
                | Instruction::Pow { dst, left, right }
                | Instruction::Equal { dst, left, right }
                | Instruction::LessThan { dst, left, right }
                | Instruction::Concat { dst, left, right } => { reg(*dst)?; reg(*left)?; reg(*right)?; }
                Instruction::Jump { target } => {
                    if *target as usize >= function.instructions.len() {
                        return Err(fail(function_index, Some(pc), format!("jump target {} is out of range", target)));
                    }
                }
                Instruction::JumpIfFalse { condition, target } => {
                    reg(*condition)?;
                    if *target as usize >= function.instructions.len() {
                        return Err(fail(function_index, Some(pc), format!("conditional jump target {} is out of range", target)));
                    }
                }
                Instruction::Call { function: callee, first_arg, arg_count, first_result, result_count } => {
                    reg(*callee)?;
                    range(*first_arg, *arg_count)?;
                    range(*first_result, *result_count)?;
                }
                Instruction::Return { first, count } | Instruction::Vararg { first, count } => range(*first, *count)?,
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn module(instructions: Vec<Instruction>) -> Module {
        Module {
            version: BYTECODE_VERSION,
            entry: 0,
            functions: vec![FunctionProto {
                name: "main".into(),
                register_count: 4,
                parameter_count: 0,
                is_vararg: true,
                constants: vec![Constant::Number(2.0), Constant::String("print".into())],
                instructions,
            }],
        }
    }

    #[test]
    fn accepts_a_valid_register_program() {
        let program = module(vec![
            Instruction::LoadConst { dst: 0, constant: 0 },
            Instruction::Move { dst: 1, src: 0 },
            Instruction::Return { first: 1, count: 1 },
        ]);
        assert_eq!(verify(&program), Ok(()));
    }

    #[test]
    fn rejects_invalid_registers() {
        let program = module(vec![Instruction::LoadNil { dst: 9 }]);
        assert!(verify(&program).unwrap_err().message.contains("outside register_count"));
    }

    #[test]
    fn rejects_invalid_constant_indexes() {
        let program = module(vec![Instruction::LoadConst { dst: 0, constant: 99 }]);
        assert!(verify(&program).unwrap_err().message.contains("constant index"));
    }

    #[test]
    fn rejects_invalid_jump_targets() {
        let program = module(vec![Instruction::Jump { target: 99 }]);
        assert!(verify(&program).unwrap_err().message.contains("jump target"));
    }

    #[test]
    fn rejects_non_string_global_names() {
        let program = module(vec![Instruction::GetGlobal { dst: 0, name: 0 }]);
        assert!(verify(&program).unwrap_err().message.contains("global name"));
    }

    #[test]
    fn validates_call_register_windows() {
        let program = module(vec![Instruction::Call {
            function: 0, first_arg: 3, arg_count: 2, first_result: 0, result_count: 1,
        }]);
        assert!(verify(&program).unwrap_err().message.contains("register range"));
    }
}
